import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { createDrinkEntry } from "@/modules/checkins/application/drinkEntryCommands";
import { DrinkEntryFixtureFactory } from "./fixtures/DrinkEntryFixtureFactory";
import { flushAfterCallbacks } from "./setup";

const fixtures = new DrinkEntryFixtureFactory(db);
const HERE = { lat: 52.370216, lng: 4.895168 };
type Place = { venue: string | null; lat: number | null; lng: number | null };

async function log(user: { id: string; username: string; avatarUrl: string | null }, place: Place, createdAt = Date.now()) {
  const result = await createDrinkEntry(
    user.id,
    { drinkName: null, drinkType: "Beer", photoUrl: null, photoLqip: null, createdAt, ...place },
    { username: user.username, avatarUrl: user.avatarUrl }
  );
  return db.drinkEntry.findUniqueOrThrow({ where: { id: result.id! }, include: { venue: true } });
}

describe("shared venues", () => {
  it("never lends one person's location to another who typed the same name", async () => {
    const [a, b] = [await fixtures.createUser(), await fixtures.createUser()];
    await log(a, { venue: "Home", ...HERE });

    const theirs = await log(b, { venue: "Home", lat: null, lng: null });

    expect(theirs.venue!.lat).toBeNull();
  });

  it("never writes one person's location onto another's venue", async () => {
    const [a, b] = [await fixtures.createUser(), await fixtures.createUser()];
    const first = await log(a, { venue: "Home", lat: null, lng: null });

    await log(b, { venue: "Home", ...HERE });

    expect((await db.venue.findUniqueOrThrow({ where: { id: first.venueId! } })).lat).toBeNull();
  });

  it("still recognises your own venue by name, and shares one both people are actually at", async () => {
    const [a, b] = [await fixtures.createUser(), await fixtures.createUser()];
    const named = await log(a, { venue: "Café Gollem", lat: null, lng: null });
    const located = await log(a, { venue: "café gollem", ...HERE });
    const other = await log(b, { venue: "Café Gollem", ...HERE });

    expect(located.venueId).toBe(named.venueId);
    expect(other.venueId).toBe(named.venueId);
  });
});

describe("achievements follow the stored venue", () => {
  it("doesn't count a differently typed name as a new place", async () => {
    const user = await fixtures.createUser();
    const at = Date.now() - 6 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 24; i++) await log(user, { venue: `Bar ${i}`, lat: null, lng: null }, at + i * 1000);

    await log(user, { venue: "BAR 3", lat: null, lng: null }, at + 60_000);
    await flushAfterCallbacks();
    const count = () => db.notification.count({ where: { userId: user.id, type: "ACHIEVEMENT", achievementLabel: "Cartographer" } });
    expect(await count()).toBe(0);

    await log(user, { venue: "Bar 24", lat: null, lng: null }, at + 61_000);
    await flushAfterCallbacks();
    expect(await count()).toBe(1);
  });
});
