import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingCheckin } from "./pendingCheckins";

const { getAllPendingCheckins, updatePendingCheckin, removePendingCheckin } = vi.hoisted(() => ({
  getAllPendingCheckins: vi.fn(),
  updatePendingCheckin: vi.fn(),
  removePendingCheckin: vi.fn(),
}));
const { uploadMock } = vi.hoisted(() => ({ uploadMock: vi.fn() }));
const { addDrinkMock } = vi.hoisted(() => ({ addDrinkMock: vi.fn() }));

vi.mock("@/modules/checkins/client/pendingCheckins", () => ({ getAllPendingCheckins, updatePendingCheckin, removePendingCheckin }));
vi.mock("@/modules/photo-upload/client", () => ({ PhotoUploader: { upload: uploadMock } }));
vi.mock("@/modules/checkins/actions/drinkController", () => ({ addDrink: addDrinkMock }));
vi.mock("@/modules/achievements/domain/achievements", () => ({ triggerConfetti: vi.fn() }));
const { invalidateCachedPages } = vi.hoisted(() => ({ invalidateCachedPages: vi.fn() }));
vi.mock("@/lib/swCache", () => ({ invalidateCachedPages }));
vi.mock("@/components/ui/toast-pill", () => ({ showToast: vi.fn() }));

import { flushPendingCheckins } from "./syncPendingCheckins";

function entry(overrides: Partial<PendingCheckin> = {}): PendingCheckin {
  return {
    id: "entry-1",
    userId: "user-1",
    createdAt: 0,
    status: "queued",
    payload: { drinkName: "IPA", drinkType: "Beer", venue: null, lat: null, lng: null },
    photo: { kind: "none" },
    ...overrides,
  };
}

describe("flushPendingCheckins", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    updatePendingCheckin.mockResolvedValue(undefined);
    removePendingCheckin.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("scopes its read of the queue to the caller's own userId — this store is shared across whoever is logged into the device", async () => {
    getAllPendingCheckins.mockResolvedValue([]);

    await flushPendingCheckins("user-42", true, { silent: true });

    expect(getAllPendingCheckins).toHaveBeenCalledWith("user-42");
  });

  it("passes each entry's own id as addDrink's idempotency key so a retried sync can't create a duplicate row", async () => {
    getAllPendingCheckins.mockResolvedValue([entry({ id: "entry-abc" })]);
    addDrinkMock.mockResolvedValue({});

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(addDrinkMock).toHaveBeenCalledWith(expect.objectContaining({ clientId: "entry-abc" }));
  });

  it("coalesces an overlapping call into one more pass instead of dropping it, so a check-in queued mid-flight still gets synced without waiting for the next external trigger", async () => {
    vi.useRealTimers(); // this test cares about microtask ordering, not the sync timeout
    getAllPendingCheckins
      .mockResolvedValueOnce([entry({ id: "first" })])
      .mockResolvedValueOnce([entry({ id: "second" })]);

    let resolveFirstAddDrink: (value: { achievementUnlocked?: boolean }) => void = () => {};
    const firstAddDrink = new Promise<{ achievementUnlocked?: boolean }>((resolve) => {
      resolveFirstAddDrink = resolve;
    });
    addDrinkMock.mockImplementationOnce(() => firstAddDrink).mockResolvedValueOnce({});

    const flush1 = flushPendingCheckins("user-1", true, { silent: true });
    // Wait until pass 1 is hung mid-addDrink for "first" before the second,
    // overlapping call arrives — this is the exact window a plain
    // `if (flushing) return` used to drop entirely.
    await vi.waitFor(() => expect(addDrinkMock).toHaveBeenCalledTimes(1));
    const flush2 = flushPendingCheckins("user-1", true, { silent: true });

    resolveFirstAddDrink({});
    await Promise.all([flush1, flush2]);

    expect(getAllPendingCheckins).toHaveBeenCalledTimes(2);
    expect(removePendingCheckin).toHaveBeenCalledWith("first");
    expect(removePendingCheckin).toHaveBeenCalledWith("second");
  });

  it("marks an entry failed once its addDrink call passes the sync timeout, and still processes the next entry", async () => {
    getAllPendingCheckins.mockResolvedValue([entry({ id: "stuck" }), entry({ id: "second" })]);
    addDrinkMock
      .mockImplementationOnce(() => new Promise(() => {})) // never resolves — the exact hang PR #261 fixed
      .mockResolvedValueOnce({});

    const flush = flushPendingCheckins("user-1", true, { silent: true });
    await vi.advanceTimersByTimeAsync(45_000);
    await flush;

    expect(updatePendingCheckin).toHaveBeenCalledWith("stuck", { status: "failed", lastError: expect.any(String) });
    expect(removePendingCheckin).toHaveBeenCalledWith("second");
  });

  it("re-queues (rather than fails) an entry on an immediate network error, and still processes the rest of the pass", async () => {
    getAllPendingCheckins.mockResolvedValue([entry({ id: "offline" }), entry({ id: "next" })]);
    addDrinkMock.mockRejectedValueOnce(new Error("network error")).mockResolvedValueOnce({});

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(updatePendingCheckin).toHaveBeenCalledWith("offline", { status: "queued" });
    expect(addDrinkMock).toHaveBeenCalledTimes(2);
    expect(removePendingCheckin).toHaveBeenCalledWith("next");
  });

  it("doesn't let one entry's network error abort entries further down the queue", async () => {
    getAllPendingCheckins.mockResolvedValue([
      entry({ id: "first" }),
      entry({ id: "flaky" }),
      entry({ id: "third" }),
    ]);
    addDrinkMock
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("transient network error"))
      .mockResolvedValueOnce({});

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(addDrinkMock).toHaveBeenCalledTimes(3);
    expect(removePendingCheckin).toHaveBeenCalledWith("first");
    expect(updatePendingCheckin).toHaveBeenCalledWith("flaky", { status: "queued" });
    expect(removePendingCheckin).toHaveBeenCalledWith("third");
  });

  it("marks an entry failed (and continues the pass) when the server responds with an error result", async () => {
    getAllPendingCheckins.mockResolvedValue([entry({ id: "rejected" }), entry({ id: "next" })]);
    addDrinkMock.mockResolvedValueOnce({ error: "That code doesn't match any crew." }).mockResolvedValueOnce({});

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(updatePendingCheckin).toHaveBeenCalledWith("rejected", {
      status: "failed",
      lastError: "That code doesn't match any crew.",
    });
    expect(removePendingCheckin).toHaveBeenCalledWith("next");
  });

  it("keeps an entry queued (not failed) when the gateway says the limiter or an upstream service said not now", async () => {
    getAllPendingCheckins.mockResolvedValue([entry({ id: "limited" })]);
    addDrinkMock.mockResolvedValueOnce({ error: "Too many requests. Try again shortly.", code: "RATE_LIMITED" });

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(updatePendingCheckin).toHaveBeenCalledWith("limited", {
      status: "queued",
      lastError: "Too many requests. Try again shortly.",
    });
    expect(removePendingCheckin).not.toHaveBeenCalled();
  });

  it.each(["CONFLICT", "UNAUTHENTICATED"])("keeps an entry queued when the session is not the account it was queued under (%s)", async (code) => {
    getAllPendingCheckins.mockResolvedValue([entry({ id: "other-account" })]);
    addDrinkMock.mockResolvedValueOnce({ error: "Nope", code });

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(addDrinkMock).toHaveBeenCalledWith(expect.objectContaining({ expectedUserId: "user-1" }));
    expect(updatePendingCheckin).toHaveBeenCalledWith("other-account", { status: "queued", lastError: "Nope" });
  });

  it("evicts the pages a synced check-in changed from the service worker's cache", async () => {
    getAllPendingCheckins.mockResolvedValue([entry()]);
    addDrinkMock.mockResolvedValue({ revalidatedPaths: ["/sessions/s1", "/dashboard"] });

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(invalidateCachedPages).toHaveBeenCalledWith(["/sessions/s1", "/dashboard"]);
  });

  it("never keeps a photo that was stored under another account, so the entry can still sync later", async () => {
    getAllPendingCheckins.mockResolvedValue([entry({ id: "raw", photo: rawPhoto("p.jpg") })]);
    uploadMock.mockResolvedValueOnce({ url: "/uploads/entries-photos/user-2/p.webp", lqip: null });

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(addDrinkMock).not.toHaveBeenCalled();
    expect(updatePendingCheckin).toHaveBeenLastCalledWith("raw", { status: "queued" });
  });

  it("skips entries already marked failed without calling addDrink", async () => {
    getAllPendingCheckins.mockResolvedValue([entry({ id: "already-failed", status: "failed" })]);

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(addDrinkMock).not.toHaveBeenCalled();
  });

  function rawPhoto(name: string): PendingCheckin["photo"] {
    return { kind: "raw", arrayBuffer: new ArrayBuffer(1), type: "image/jpeg", name };
  }

  it("uploads photos for every queued entry concurrently, not one at a time", async () => {
    vi.useRealTimers(); // this test cares about microtask ordering, not the sync timeout
    getAllPendingCheckins.mockResolvedValue([
      entry({ id: "a", photo: rawPhoto("a.jpg") }),
      entry({ id: "b", photo: rawPhoto("b.jpg") }),
    ]);
    let resolveFirst: (value: { url: string; lqip: null }) => void = () => {};
    const firstUpload = new Promise<{ url: string; lqip: null }>((resolve) => {
      resolveFirst = resolve;
    });
    uploadMock.mockImplementationOnce(() => firstUpload).mockResolvedValueOnce({ url: "/uploads/entries-photos/user-1/b.webp", lqip: null });
    addDrinkMock.mockResolvedValue({});

    const flush = flushPendingCheckins("user-1", true, { silent: true });
    // b's upload should get kicked off even though a's is still unresolved —
    // proving they run in parallel rather than b waiting for a to settle
    // first. Polled rather than a fixed number of `await Promise.resolve()`
    // hops, since exactly how many microtask turns precede this is an
    // implementation detail of flushPendingCheckins, not this test's concern.
    await vi.waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(2));

    resolveFirst({ url: "/uploads/entries-photos/user-1/a.webp", lqip: null });
    await flush;

    expect(addDrinkMock).toHaveBeenCalledWith(expect.objectContaining({ photoUrl: "/uploads/entries-photos/user-1/a.webp" }));
    expect(addDrinkMock).toHaveBeenCalledWith(expect.objectContaining({ photoUrl: "/uploads/entries-photos/user-1/b.webp" }));
    expect(removePendingCheckin).toHaveBeenCalledWith("a");
    expect(removePendingCheckin).toHaveBeenCalledWith("b");
  });

  it("reuses an already-uploaded photo without calling PhotoUploader.upload again", async () => {
    getAllPendingCheckins.mockResolvedValue([
      entry({ id: "resumed", photo: { kind: "uploaded", url: "existing-url", lqip: "lqip-data" } }),
    ]);
    addDrinkMock.mockResolvedValue({});

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(uploadMock).not.toHaveBeenCalled();
    expect(addDrinkMock).toHaveBeenCalledWith(
      expect.objectContaining({ photoUrl: "existing-url", photoLqip: "lqip-data" })
    );
    expect(removePendingCheckin).toHaveBeenCalledWith("resumed");
  });

  it("doesn't let one entry's failed photo upload block addDrink for other entries", async () => {
    getAllPendingCheckins.mockResolvedValue([
      entry({ id: "bad-photo", photo: rawPhoto("bad.jpg") }),
      entry({ id: "fine", photo: rawPhoto("fine.jpg") }),
    ]);
    uploadMock.mockResolvedValueOnce({ error: "Failed to process photo." }).mockResolvedValueOnce({ url: "/uploads/entries-photos/user-1/fine.webp", lqip: null });
    addDrinkMock.mockResolvedValue({});

    await flushPendingCheckins("user-1", true, { silent: true });

    expect(updatePendingCheckin).toHaveBeenCalledWith("bad-photo", { status: "queued" });
    expect(addDrinkMock).toHaveBeenCalledTimes(1);
    expect(addDrinkMock).toHaveBeenCalledWith(expect.objectContaining({ photoUrl: "/uploads/entries-photos/user-1/fine.webp" }));
    expect(removePendingCheckin).toHaveBeenCalledWith("fine");
  });
});
