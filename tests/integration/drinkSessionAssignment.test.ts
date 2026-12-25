import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { createDrinkEntry, deleteDrinkEntry } from "@/modules/checkins/application/drinkEntryCommands";
import { DrinkEntryFixtureFactory } from "./fixtures/DrinkEntryFixtureFactory";

const fixtures = new DrinkEntryFixtureFactory(db);

const emptyPayload = {
  drinkName: null,
  drinkType: "Beer" as const,
  venue: null,
  lat: null,
  lng: null,
  photoUrl: null,
  photoLqip: null,
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function createAt(
  userId: string,
  actor: { username: string; avatarUrl: string | null },
  createdAt: number
) {
  const result = await createDrinkEntry(userId, { ...emptyPayload, createdAt }, actor);
  if (result.error) throw new Error(result.error);
  return db.drinkEntry.findUniqueOrThrow({ where: { id: result.id! } });
}

describe("createDrinkEntry session placement", () => {
  it("attaches to the prior session when within the 4h gap", async () => {
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const base = Date.now() - 2 * DAY;

    const a = await createAt(user.id, actor, base);
    const b = await createAt(user.id, actor, base + HOUR);

    expect(b.sessionId).toBe(a.sessionId);
    const session = await db.drinkSession.findUniqueOrThrow({ where: { id: a.sessionId } });
    expect(session.endedAt.getTime()).toBe(b.createdAt.getTime());
  });

  it("attaches to the following session when backdated just before it", async () => {
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const base = Date.now() - 2 * DAY;

    const a = await createAt(user.id, actor, base);
    const b = await createAt(user.id, actor, base - HOUR); // backdated, earlier than a

    expect(b.sessionId).toBe(a.sessionId); // id stays put — permanent once created
    const session = await db.drinkSession.findUniqueOrThrow({ where: { id: a.sessionId } });
    expect(session.startedAt.getTime()).toBe(b.createdAt.getTime());
  });

  it("starts a new session when outside the gap on both sides", async () => {
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const base = Date.now() - 2 * DAY;

    const a = await createAt(user.id, actor, base);
    const c = await createAt(user.id, actor, base + 8 * HOUR);

    expect(c.sessionId).not.toBe(a.sessionId);
    expect(c.sessionId).toBe(c.id);
  });

  it("merges two sessions when a backdated check-in bridges the gap", async () => {
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const base = Date.now() - 2 * DAY;

    const a = await createAt(user.id, actor, base);
    const c = await createAt(user.id, actor, base + 8 * HOUR);
    expect(c.sessionId).not.toBe(a.sessionId);
    const originalLoserSessionId = c.sessionId;

    const bridging = await createAt(user.id, actor, base + 4 * HOUR); // 4h from both

    const survivorId = a.sessionId;
    const [aAfter, bridgingAfter, cAfter] = await Promise.all([
      db.drinkEntry.findUniqueOrThrow({ where: { id: a.id } }),
      db.drinkEntry.findUniqueOrThrow({ where: { id: bridging.id } }),
      db.drinkEntry.findUniqueOrThrow({ where: { id: c.id } }),
    ]);
    expect(aAfter.sessionId).toBe(survivorId);
    expect(bridgingAfter.sessionId).toBe(survivorId);
    expect(cAfter.sessionId).toBe(survivorId);

    const loserSession = await db.drinkSession.findUnique({ where: { id: originalLoserSessionId } });
    expect(loserSession).toBeNull();

    const survivor = await db.drinkSession.findUniqueOrThrow({ where: { id: survivorId } });
    expect(survivor.startedAt.getTime()).toBe(aAfter.createdAt.getTime());
    expect(survivor.endedAt.getTime()).toBe(cAfter.createdAt.getTime());
  });

  it("reassigns the losing session's Cheer/Comment/Notification links to the survivor instead of losing them", async () => {
    // Regression test: Cheer/Comment are FK'd to DrinkSession with
    // onDelete: Cascade — merging used to delete the losing DrinkSession row
    // without moving its Cheer/Comment rows first, silently cascade-deleting
    // them even though the check-ins they're about are still alive (now
    // under the survivor's id).
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const alice = await fixtures.createUser();
    const bob = await fixtures.createUser();
    const base = Date.now() - 2 * DAY;

    const a = await createAt(user.id, actor, base);
    const c = await createAt(user.id, actor, base + 8 * HOUR);
    const survivorId = a.sessionId;
    const loserId = c.sessionId;

    // alice cheers + comments on the eventual loser; bob cheers on the
    // eventual survivor too, so the merge also has to dedupe alice's cheer
    // if she'd cheered both — here she's only cheered the loser, so hers
    // should carry over untouched, and bob's on the survivor should be
    // completely unaffected.
    await db.cheer.create({ data: { sessionId: loserId, userId: alice.id } });
    await db.cheer.create({ data: { sessionId: survivorId, userId: bob.id } });
    await db.comment.create({ data: { sessionId: loserId, userId: alice.id, body: "nice one" } });
    await db.notification.create({
      data: { userId: bob.id, type: "SESSION_START", actorId: user.id, entryId: loserId },
    });

    await createAt(user.id, actor, base + 4 * HOUR); // bridges a and c

    const [cheers, comments, notifications] = await Promise.all([
      db.cheer.findMany({ where: { sessionId: { in: [survivorId, loserId] } } }),
      db.comment.findMany({ where: { sessionId: { in: [survivorId, loserId] } } }),
      db.notification.findMany({ where: { entryId: { in: [survivorId, loserId] } } }),
    ]);

    expect(cheers).toHaveLength(2);
    expect(cheers.every((c) => c.sessionId === survivorId)).toBe(true);
    expect(cheers.map((c) => c.userId).sort()).toEqual([alice.id, bob.id].sort());

    expect(comments).toHaveLength(1);
    expect(comments[0]!.sessionId).toBe(survivorId);

    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.entryId).toBe(survivorId);
  });

  it("keeps the later session's name when only that one was named", async () => {
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const base = Date.now() - 2 * DAY;
    const a = await createAt(user.id, actor, base);
    const b = await createAt(user.id, actor, base + 6 * HOUR);
    await db.drinkSession.update({ where: { id: b.sessionId }, data: { name: "Birthday" } });

    await createAt(user.id, actor, base + 3 * HOUR);

    expect((await db.drinkSession.findUniqueOrThrow({ where: { id: a.sessionId } })).name).toBe("Birthday");
  });

  it("dedupes a cheer when the same user cheered both sessions being merged", async () => {
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const alice = await fixtures.createUser();
    const base = Date.now() - 2 * DAY;

    const a = await createAt(user.id, actor, base);
    const c = await createAt(user.id, actor, base + 8 * HOUR);
    const survivorId = a.sessionId;
    const loserId = c.sessionId;

    await db.cheer.create({ data: { sessionId: survivorId, userId: alice.id } });
    await db.cheer.create({ data: { sessionId: loserId, userId: alice.id } });

    await createAt(user.id, actor, base + 4 * HOUR); // bridges a and c

    const cheers = await db.cheer.findMany({ where: { userId: alice.id } });
    expect(cheers).toHaveLength(1);
    expect(cheers[0]!.sessionId).toBe(survivorId);
  });

  it("handles a colliding cheer and a clear cheer in the same merge without either interfering with the other", async () => {
    // Regression test for the parallelized merge (modules/checkins/application/drinkEntryCommands.ts):
    // the collision-delete and clear-reassign now run concurrently via
    // Promise.all since they target disjoint user-id sets — this pins that
    // both branches still land correctly when a single merge needs both at once.
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const alice = await fixtures.createUser(); // cheered both -> collision, loser copy dropped
    const bob = await fixtures.createUser(); // cheered only the loser -> reassigned to survivor
    const carol = await fixtures.createUser(); // cheered only the survivor -> untouched
    const base = Date.now() - 2 * DAY;

    const a = await createAt(user.id, actor, base);
    const c = await createAt(user.id, actor, base + 8 * HOUR);
    const survivorId = a.sessionId;
    const loserId = c.sessionId;

    await db.cheer.create({ data: { sessionId: survivorId, userId: alice.id } });
    await db.cheer.create({ data: { sessionId: loserId, userId: alice.id } });
    await db.cheer.create({ data: { sessionId: loserId, userId: bob.id } });
    await db.cheer.create({ data: { sessionId: survivorId, userId: carol.id } });

    await createAt(user.id, actor, base + 4 * HOUR); // bridges a and c

    const cheers = await db.cheer.findMany({ where: { sessionId: { in: [survivorId, loserId] } } });
    expect(cheers).toHaveLength(3);
    expect(cheers.every((cheer) => cheer.sessionId === survivorId)).toBe(true);
    expect(cheers.map((cheer) => cheer.userId).sort()).toEqual([alice.id, bob.id, carol.id].sort());
  });
});

describe("createDrinkEntry concurrent session assignment", () => {
  it("serializes two concurrent check-ins for the same user into one session instead of racing into two", async () => {
    // Regression test for the pg_advisory_xact_lock in createDrinkEntry:
    // assignSessionForNewEntry is read-then-write with no locking of its
    // own, so two concurrent creates (double-submit, two tabs/devices)
    // could each see "no session yet" and each create their own — instead
    // of one correctly attaching to the other, as the 4h gap says they
    // should. Without the lock this is flaky-fails-sometimes rather than
    // reliably red, since it depends on both transactions' queries
    // overlapping — but the lock makes the outcome deterministic either way.
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const now = Date.now();

    const [first, second] = await Promise.all([
      createAt(user.id, actor, now),
      createAt(user.id, actor, now + 60 * 1000), // 1 minute apart, well within the 4h gap
    ]);

    expect(first.sessionId).toBe(second.sessionId);
    const sessions = await db.drinkSession.findMany({ where: { userId: user.id } });
    expect(sessions).toHaveLength(1);
  });
});

describe("createDrinkEntry backdating trust window", () => {
  it("clamps createdAt beyond MAX_BACKDATE_MS to now", async () => {
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const tooOld = Date.now() - 10 * DAY;

    const before = Date.now();
    const entry = await createAt(user.id, actor, tooOld);
    const after = Date.now();

    expect(entry.createdAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(entry.createdAt.getTime()).toBeLessThanOrEqual(after);
  });

  it("accepts createdAt within the trust window", async () => {
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const withinWindow = Date.now() - 3 * DAY;

    const entry = await createAt(user.id, actor, withinWindow);
    expect(entry.createdAt.getTime()).toBe(withinWindow);
  });
});

describe("deleteDrinkEntry session recomputation", () => {
  it("splits even when the later cluster starts with the check-in the session took its id from", async () => {
    const user = await fixtures.createUser();
    const actor = { username: user.username, avatarUrl: user.avatarUrl };
    const base = Date.now() - 2 * DAY;

    // `anchor` is logged first, so the session's permanent id is anchor's id;
    // both backdated check-ins then join in front of it.
    const anchor = await createAt(user.id, actor, base);
    const middle = await createAt(user.id, actor, base - 3 * HOUR);
    const first = await createAt(user.id, actor, base - 5 * HOUR);
    expect(first.sessionId).toBe(anchor.id);

    const result = await deleteDrinkEntry(user.id, { id: middle.id });

    expect(result.error).toBeUndefined();
    const firstAfter = await db.drinkEntry.findUniqueOrThrow({ where: { id: first.id } });
    const anchorAfter = await db.drinkEntry.findUniqueOrThrow({ where: { id: anchor.id } });
    expect(firstAfter.sessionId).toBe(anchor.id);
    expect(anchorAfter.sessionId).not.toBe(anchor.id);
    expect(await db.drinkSession.count({ where: { userId: user.id } })).toBe(2);
  });

  it("deletes the session row when its only entry is removed", async () => {
    const owner = await fixtures.createUser();
    const entry = await fixtures.createDrinkEntry(owner.id);
    const sessionId = (await db.drinkEntry.findUniqueOrThrow({ where: { id: entry.id } })).sessionId;

    await deleteDrinkEntry(owner.id, { id: entry.id });

    const session = await db.drinkSession.findUnique({ where: { id: sessionId } });
    expect(session).toBeNull();
  });

  it("splits a session when removing a bridging entry exposes a >4h gap", async () => {
    const owner = await fixtures.createUser();
    const base = Date.now() - 2 * DAY;

    const a = await fixtures.createDrinkEntry(owner.id, { createdAt: new Date(base) });
    const sharedSessionId = (await db.drinkEntry.findUniqueOrThrow({ where: { id: a.id } })).sessionId;
    const b = await fixtures.createDrinkEntry(owner.id, {
      createdAt: new Date(base + 3 * HOUR),
      sessionId: sharedSessionId,
    });
    const c = await fixtures.createDrinkEntry(owner.id, {
      createdAt: new Date(base + 6 * HOUR),
      sessionId: sharedSessionId,
    });

    await deleteDrinkEntry(owner.id, { id: b.id });

    const [aAfter, cAfter] = await Promise.all([
      db.drinkEntry.findUniqueOrThrow({ where: { id: a.id } }),
      db.drinkEntry.findUniqueOrThrow({ where: { id: c.id } }),
    ]);

    expect(aAfter.sessionId).toBe(sharedSessionId);
    expect(cAfter.sessionId).not.toBe(sharedSessionId);
    expect(cAfter.sessionId).toBe(c.id);

    const originalSession = await db.drinkSession.findUniqueOrThrow({ where: { id: sharedSessionId } });
    expect(originalSession.startedAt.getTime()).toBe(aAfter.createdAt.getTime());
    expect(originalSession.endedAt.getTime()).toBe(aAfter.createdAt.getTime());

    const newSession = await db.drinkSession.findUniqueOrThrow({ where: { id: cAfter.sessionId } });
    expect(newSession.startedAt.getTime()).toBe(cAfter.createdAt.getTime());
    expect(newSession.endedAt.getTime()).toBe(cAfter.createdAt.getTime());
  });

  it("splits into three sessions when deleting exposes two separate >4h gaps at once", async () => {
    const owner = await fixtures.createUser();
    const base = Date.now() - 2 * DAY;

    // a, b, c, d, e all <=4h from their neighbour — one session of 5 — but
    // deleting c (the middle) exposes a>4h gaps on both sides of where it
    // was, splitting into three: [a,b], [d], [e].
    const a = await fixtures.createDrinkEntry(owner.id, { createdAt: new Date(base) });
    const sharedSessionId = (await db.drinkEntry.findUniqueOrThrow({ where: { id: a.id } })).sessionId;
    const b = await fixtures.createDrinkEntry(owner.id, {
      createdAt: new Date(base + 3 * HOUR),
      sessionId: sharedSessionId,
    });
    const c = await fixtures.createDrinkEntry(owner.id, {
      createdAt: new Date(base + 6 * HOUR),
      sessionId: sharedSessionId,
    });
    const d = await fixtures.createDrinkEntry(owner.id, {
      createdAt: new Date(base + 9 * HOUR),
      sessionId: sharedSessionId,
    });
    const e = await fixtures.createDrinkEntry(owner.id, {
      createdAt: new Date(base + 16 * HOUR),
      sessionId: sharedSessionId,
    });

    await deleteDrinkEntry(owner.id, { id: c.id });

    const [aAfter, bAfter, dAfter, eAfter] = await Promise.all(
      [a, b, d, e].map((entry) => db.drinkEntry.findUniqueOrThrow({ where: { id: entry.id } }))
    );

    expect(aAfter!.sessionId).toBe(sharedSessionId);
    expect(bAfter!.sessionId).toBe(sharedSessionId);
    expect(dAfter!.sessionId).toBe(d.id);
    expect(eAfter!.sessionId).toBe(e.id);
    expect(new Set([aAfter!.sessionId, bAfter!.sessionId, dAfter!.sessionId, eAfter!.sessionId]).size).toBe(3);

    const sessions = await db.drinkSession.findMany({
      where: { id: { in: [sharedSessionId, d.id, e.id] } },
    });
    expect(sessions).toHaveLength(3);
  });
});
