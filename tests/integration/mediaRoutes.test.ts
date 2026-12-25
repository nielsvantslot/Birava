import { randomUUID } from "crypto";
import { afterEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { avatarSrc, drinkPhotoSrc } from "@/lib/utils";
import { GET as getAvatar } from "@/app/api/avatars/[userId]/route";
import { GET as getPhoto } from "@/app/api/photos/[entryId]/route";
import { DELETE as deleteUpload } from "@/app/api/uploads/drink-photo/route";
import { avatarPhotoService } from "@/modules/media/server/avatarPhoto";
import { drinkPhotoService } from "@/modules/media/server/photoUpload";
import { DrinkEntryFixtureFactory } from "./fixtures/DrinkEntryFixtureFactory";
import { loginAs } from "./support/loginAs";

const fixtures = new DrinkEntryFixtureFactory(db);
const file = () => new File(["x"], "p.webp", { type: "image/webp" });
const get = (path: string) => new Request(`http://app.test${path}`, { headers: { host: "app.test" } });

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const remove of cleanup.splice(0)) await remove();
});

async function signedInUser() {
  const user = await fixtures.createUser();
  await loginAs(user.id);
  return user;
}

async function storedPhoto(userId: string): Promise<string> {
  const { url } = await drinkPhotoService.store(file(), userId);
  cleanup.push(() => drinkPhotoService.remove(url, userId));
  return url;
}

async function checkinWithPhoto(userId: string, photoUrl: string) {
  const now = new Date();
  const session = await db.drinkSession.create({ data: { id: randomUUID(), userId, startedAt: now, endedAt: now } });
  return db.drinkEntry.create({ data: { userId, sessionId: session.id, drinkType: "Beer", photoUrl, createdAt: now } });
}

function discard(url: string) {
  return deleteUpload(
    new Request("http://app.test/api/uploads/drink-photo", {
      method: "DELETE",
      headers: { "content-type": "application/json", host: "app.test" },
      body: JSON.stringify({ url }),
    }),
    { params: Promise.resolve({}) }
  );
}

describe("DELETE /api/uploads/drink-photo", () => {
  it("keeps a photo a check-in uses, and deletes one nothing uses", async () => {
    const user = await signedInUser();
    const used = await storedPhoto(user.id);
    const unused = await storedPhoto(user.id);
    await checkinWithPhoto(user.id, used);

    expect((await discard(used)).status).toBe(200);
    expect((await discard(unused)).status).toBe(200);

    expect(await drinkPhotoService.read(used)).not.toBeNull();
    expect(await drinkPhotoService.read(unused)).toBeNull();
  });
});

describe("caching of served media", () => {
  it("lets a photo be kept only under the URL of its current version", async () => {
    const user = await signedInUser();
    const photoUrl = await storedPhoto(user.id);
    const { id: entryId } = await checkinWithPhoto(user.id, photoUrl);
    const cacheControl = async (path: string) =>
      (await getPhoto(get(path), { params: Promise.resolve({ entryId }) })).headers.get("cache-control");

    expect(await cacheControl(drinkPhotoSrc(entryId, undefined, photoUrl))).toContain("immutable");
    expect(await cacheControl(drinkPhotoSrc(entryId))).toBe("private, no-cache");
    expect(await cacheControl(drinkPhotoSrc(entryId, undefined, "replaced"))).toBe("private, no-cache");
  });

  it("does the same for an avatar", async () => {
    const user = await signedInUser();
    const { url } = await avatarPhotoService.store(file(), user.id);
    cleanup.push(() => avatarPhotoService.remove(url, user.id));
    await db.user.update({ where: { id: user.id }, data: { avatarUrl: url } });
    const cacheControl = async (path: string) =>
      (await getAvatar(get(path), { params: Promise.resolve({ userId: user.id }) })).headers.get("cache-control");

    expect(await cacheControl(avatarSrc(user.id, url))).toContain("immutable");
    expect(await cacheControl(avatarSrc(user.id))).toBe("private, no-cache");
  });
});
