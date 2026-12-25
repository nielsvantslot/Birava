import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { del, list } from "@vercel/blob";
import { db } from "@/lib/db";
import { Env } from "@/lib/env/Env";
import { cleanupOrphanedBlobs } from "@/modules/media/application/photoCleanupCommands";
import { DrinkEntryFixtureFactory } from "./fixtures/DrinkEntryFixtureFactory";

vi.mock("@vercel/blob", async (original) => ({ ...(await original<typeof import("@vercel/blob")>()), list: vi.fn(), del: vi.fn() }));

const fixtures = new DrinkEntryFixtureFactory(db);
const DAY = 24 * 60 * 60 * 1000;
const url = (path: string) => `https://blob.test/${path}`;

describe("cleanupOrphanedBlobs", () => {
  beforeEach(() => {
    vi.spyOn(Env, "isProduction", "get").mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("deletes only old files nothing refers to, shared recap images included", async () => {
    const user = await fixtures.createUser();
    const now = new Date();
    const id = crypto.randomUUID();
    await db.drinkSession.create({
      data: {
        id, userId: user.id, startedAt: now, endedAt: now,
        shareImageOpaqueUrl: url("share-images/opaque"),
        shareImageTransparentUrl: url("share-images/transparent"),
      },
    });
    await db.drinkEntry.create({ data: { id, userId: user.id, sessionId: id, drinkType: "Beer", photoUrl: url("entries-photos/used") } });
    await db.user.update({ where: { id: user.id }, data: { avatarUrl: url("avatars/used") } });

    const old = new Date(Date.now() - 8 * DAY);
    const recent = new Date(Date.now() - 6 * DAY);
    const stored: Record<string, [string, Date][]> = {
      "entries-photos/": [["used", old], ["orphan", old], ["pending", recent]],
      "avatars/": [["used", old], ["orphan", old]],
      "share-images/": [["opaque", old], ["transparent", old], ["orphan", old], ["pending", recent]],
    };
    vi.mocked(list).mockImplementation((async ({ prefix }: { prefix: string }) => ({
      blobs: stored[prefix]!.map(([name, uploadedAt]) => ({ url: url(prefix + name), uploadedAt })),
      hasMore: false,
    })) as never);

    expect(await cleanupOrphanedBlobs()).toEqual({ scanned: 9, deleted: 3, failed: 0 });
    expect(vi.mocked(del).mock.calls.map(([u]) => u)).toEqual(
      ["entries-photos/orphan", "avatars/orphan", "share-images/orphan"].map(url)
    );
  });
});
