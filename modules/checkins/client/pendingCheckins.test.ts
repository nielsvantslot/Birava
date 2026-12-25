import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addPendingCheckin } from "./pendingCheckins";

const entry = {
  id: "e1",
  userId: "u1",
  createdAt: 1,
  payload: { drinkName: null, drinkType: "Beer" as const, venue: null, lat: null, lng: null },
  photo: { kind: "none" as const },
};

/** Just enough IndexedDB for one write, whose transaction ends the way the test says. */
function stubIndexedDb(outcome: "complete" | "abort") {
  const tx: Record<string, unknown> = {
    error: new Error("QuotaExceededError"),
    objectStore: () => ({
      put: () => {
        const request: Record<string, unknown> = {};
        queueMicrotask(() => {
          (request.onsuccess as (() => void) | undefined)?.();
          (tx[`on${outcome}`] as (() => void) | undefined)?.();
        });
        return request;
      },
    }),
  };
  const open = () => {
    const request: Record<string, unknown> = { result: { transaction: () => tx } };
    queueMicrotask(() => (request.onsuccess as () => void)());
    return request;
  };
  vi.stubGlobal("indexedDB", { open });
}

describe("addPendingCheckin", () => {
  const dispatchEvent = vi.fn();
  beforeEach(() => void vi.stubGlobal("window", { dispatchEvent }));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("resolves once the write is committed, and announces it", async () => {
    stubIndexedDb("complete");
    await expect(addPendingCheckin(entry)).resolves.toBeUndefined();
    expect(dispatchEvent).toHaveBeenCalledOnce();
  });

  it("rejects when the browser has no usable IndexedDB, so nobody is told it was logged", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(addPendingCheckin(entry)).rejects.toThrow();
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it("rejects when the transaction aborts after the request succeeded (storage full)", async () => {
    stubIndexedDb("abort");
    await expect(addPendingCheckin(entry)).rejects.toThrow("QuotaExceededError");
  });
});
