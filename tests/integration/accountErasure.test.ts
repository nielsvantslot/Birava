import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  cancelAccountDeletion,
  purgeExpiredDeletedAccounts,
  requestAccountDeletion,
  updateProfileUsername,
} from "@/modules/identity/application/userCommands";
import { PurgeDeletedAccountsJob } from "@/modules/jobs/application/jobs/PurgeDeletedAccountsJob";
import { drinkPhotoService } from "@/modules/media/server/photoUpload";
import { shareImageCache } from "@/modules/sessions";
import { getFollowCounts, getFollowers, getFollowing } from "@/modules/social/server/followQueries";
import { DrinkEntryFixtureFactory } from "./fixtures/DrinkEntryFixtureFactory";

const fixtures = new DrinkEntryFixtureFactory(db);
const DAY = 24 * 60 * 60 * 1000;
const PHOTO = "https://blob.test/photo.webp";
const SHARE = "https://blob.test/share.jpg";

async function overdueAccount() {
  const user = await fixtures.createUser();
  const id = crypto.randomUUID();
  const at = new Date(Date.now() - 20 * DAY);
  await db.drinkSession.create({ data: { id, userId: user.id, startedAt: at, endedAt: at, shareImageOpaqueUrl: SHARE } });
  await db.drinkEntry.create({ data: { id, userId: user.id, sessionId: id, drinkType: "Beer", photoUrl: PHOTO, createdAt: at } });
  await db.user.update({ where: { id: user.id }, data: { deletionRequestedAt: new Date(Date.now() - 8 * DAY) } });
  return user;
}

describe("account erasure", () => {
  afterEach(() => vi.restoreAllMocks());

  it("erases the rows and every stored file, shared recap images included", async () => {
    const user = await overdueAccount();
    const photo = vi.spyOn(drinkPhotoService, "remove").mockResolvedValue();
    const share = vi.spyOn(shareImageCache, "remove").mockResolvedValue();

    expect(await purgeExpiredDeletedAccounts()).toEqual({ processed: 1, failed: 0 });

    expect(await db.user.findUnique({ where: { id: user.id } })).toBeNull();
    expect(photo).toHaveBeenCalledWith(PHOTO, user.id);
    expect(share).toHaveBeenCalledWith(SHARE);
  });

  it("touches nothing of an account that cancels after the batch was listed", async () => {
    const user = await overdueAccount();
    const crew = await db.group.create({
      data: { name: "Mine", inviteCode: "ERASE1", ownerId: user.id, members: { create: { userId: user.id, role: "OWNER" } } },
    });
    const photo = vi.spyOn(drinkPhotoService, "remove").mockResolvedValue();
    // The login lands right between listing the due accounts and handling this one.
    const list = db.user.findMany.bind(db.user);
    vi.spyOn(db.user, "findMany").mockImplementationOnce((async (args: Parameters<typeof list>[0]) => {
      const due = await list(args);
      expect(await cancelAccountDeletion(user.id)).toBe(true);
      return due;
    }) as never);

    expect(await purgeExpiredDeletedAccounts()).toEqual({ processed: 0, failed: 0 });

    expect(photo).not.toHaveBeenCalled();
    expect(await db.user.findUnique({ where: { id: user.id } })).not.toBeNull();
    expect((await db.group.findUniqueOrThrow({ where: { id: crew.id } })).ownerId).toBe(user.id);
  });

  it("fails the job when an account could not be erased", async () => {
    await overdueAccount();
    vi.spyOn(db, "$transaction").mockRejectedValue(new Error("db down"));

    await expect(new PurgeDeletedAccountsJob().run()).rejects.toThrow("could not be erased");
  });

  it("drops push subscriptions and hides the account from follow lists once deletion is requested", async () => {
    const [leaver, friend] = [await fixtures.createUser(), await fixtures.createUser()];
    await db.follow.createMany({
      data: [
        { followerId: leaver.id, followingId: friend.id },
        { followerId: friend.id, followingId: leaver.id },
      ],
    });
    await db.pushSubscription.create({ data: { userId: leaver.id, endpoint: "https://push.test/1", p256dh: "k", auth: "a" } });
    expect(await getFollowCounts(friend.id)).toEqual({ followers: 1, following: 1 });

    await requestAccountDeletion(leaver.id);

    expect(await db.pushSubscription.count({ where: { userId: leaver.id } })).toBe(0);
    expect(await getFollowers(friend.id)).toEqual([]);
    expect(await getFollowing(friend.id)).toEqual([]);
    expect(await getFollowCounts(friend.id)).toEqual({ followers: 0, following: 0 });
  });
});

describe("updateProfileUsername", () => {
  it("applies signup's length rule", async () => {
    const user = await fixtures.createUser();
    for (const username of ["", " a ", "x".repeat(31)]) {
      expect((await updateProfileUsername(user.id, { username })).error).toBe("Username must be between 2 and 30 characters.");
    }
    expect((await updateProfileUsername(user.id, { username: "renamed_ok" })).error).toBeUndefined();
  });
});
