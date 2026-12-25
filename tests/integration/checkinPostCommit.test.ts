import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { createDrinkEntry, deleteDrinkEntry, updateDrinkEntry } from "@/modules/checkins/application/drinkEntryCommands";
import { drinkPhotoService } from "@/modules/media/server/photoUpload";
import * as followQueries from "@/modules/social/server/followQueries";
import { shareImageCache } from "@/modules/sessions";
import { DrinkEntryFixtureFactory } from "./fixtures/DrinkEntryFixtureFactory";

const fixtures = new DrinkEntryFixtureFactory(db);
const HOUR = 60 * 60 * 1000;
const payload = {
  drinkName: null,
  drinkType: "Beer" as const,
  venue: null,
  lat: null,
  lng: null,
  photoUrl: null,
  photoLqip: null,
};

/**
 * Once the transaction has committed the check-in is saved (or gone). Anything
 * after that is cleanup or notification, and its failure must not be reported
 * as a failed save: a user who retries would log the drink twice.
 */
describe("work after a check-in commit", () => {
  afterEach(() => vi.restoreAllMocks());

  async function signedIn() {
    const user = await fixtures.createUser();
    return { user, actor: { username: user.username, avatarUrl: user.avatarUrl } };
  }

  it("a merge whose cached share image can't be deleted still saves the check-in", async () => {
    const { user, actor } = await signedIn();
    const base = Date.now() - 48 * HOUR;
    await createDrinkEntry(user.id, { ...payload, createdAt: base }, actor);
    const later = await createDrinkEntry(user.id, { ...payload, createdAt: base + 6 * HOUR }, actor);
    await db.drinkSession.update({ where: { id: later.id! }, data: { shareImageOpaqueUrl: "https://blob.test/x.jpg" } });
    const remove = vi.spyOn(shareImageCache, "remove").mockRejectedValue(new Error("blob down"));

    const result = await createDrinkEntry(user.id, { ...payload, createdAt: base + 3 * HOUR }, actor);

    expect(remove).toHaveBeenCalled();
    expect(result.error).toBeUndefined();
    expect(await db.drinkEntry.count({ where: { userId: user.id } })).toBe(3);
  });

  it("a failing notification lookup still reports the saved check-in", async () => {
    const { user, actor } = await signedIn();
    vi.spyOn(followQueries, "getFollowerIds").mockRejectedValue(new Error("db blip"));

    const result = await createDrinkEntry(user.id, payload, actor);

    expect(result.error).toBeUndefined();
    expect(result.id).toBeTruthy();
  });

  it("deleting or editing a check-in succeeds when its old photo can't be deleted", async () => {
    const { user, actor } = await signedIn();
    const first = await createDrinkEntry(user.id, payload, actor);
    const second = await createDrinkEntry(user.id, payload, actor);
    await db.drinkEntry.updateMany({ where: { userId: user.id }, data: { photoUrl: "https://blob.test/p.webp" } });
    const remove = vi.spyOn(drinkPhotoService, "remove").mockRejectedValue(new Error("blob down"));

    const edited = await updateDrinkEntry(user.id, { ...payload, id: first.id! });
    const deleted = await deleteDrinkEntry(user.id, { id: second.id! });

    expect(remove).toHaveBeenCalledTimes(2);
    expect(edited.error).toBeUndefined();
    expect(deleted.error).toBeUndefined();
  });
});

describe("a check-in that can't be saved", () => {
  it("fails as 'try again later', so the offline queue keeps it", async () => {
    const user = await fixtures.createUser();
    vi.spyOn(db, "$transaction").mockRejectedValueOnce(new Error("db down"));

    await expect(
      createDrinkEntry(
        user.id,
        { drinkName: null, drinkType: "Beer", venue: null, lat: null, lng: null, photoUrl: null, photoLqip: null },
        { username: user.username, avatarUrl: user.avatarUrl }
      )
    ).rejects.toMatchObject({ code: "UPSTREAM_FAILED" });
  });
});
