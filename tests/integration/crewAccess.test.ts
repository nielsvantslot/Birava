import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { createDrinkEntry } from "@/modules/checkins/application/drinkEntryCommands";
import { createGroup, kickMember } from "@/modules/crews/application/groupCommands";
import { respondToCrewInvite, sendCrewInvite } from "@/modules/crews/application/groupInviteCommands";
import { getCrewDetailForViewer, getCrewSummariesForUser } from "@/modules/crews/server/groupQueries";
import { DrinkEntryFixtureFactory } from "./fixtures/DrinkEntryFixtureFactory";
import { flushAfterCallbacks } from "./setup";

const fixtures = new DrinkEntryFixtureFactory(db);
const HOUR = 60 * 60 * 1000;
const actorOf = (u: { username: string; avatarUrl: string | null }) => ({ username: u.username, avatarUrl: u.avatarUrl });

async function crewOfThree() {
  const [owner, member, target] = [await fixtures.createUser(), await fixtures.createUser(), await fixtures.createUser()];
  const joinedAt = new Date(Date.now() - 1000 * HOUR);
  const crew = await db.group.create({
    data: {
      name: "Crew",
      inviteCode: "CREW01",
      ownerId: owner.id,
      members: {
        create: [
          { userId: owner.id, role: "OWNER", joinedAt },
          { userId: member.id, joinedAt },
          { userId: target.id, joinedAt },
        ],
      },
    },
  });
  for (const friend of [owner, member]) {
    await db.follow.createMany({
      data: [
        { followerId: friend.id, followingId: target.id },
        { followerId: target.id, followingId: friend.id },
      ],
    });
  }
  return { crew, owner, member, target };
}

describe("a removed crew member", () => {
  it("can't come back through an invite sent before the removal", async () => {
    const { crew, owner, member, target } = await crewOfThree();
    const invite = await db.groupInvite.create({
      data: { groupId: crew.id, invitedUserId: target.id, invitedById: member.id },
    });

    expect((await kickMember(owner.id, { groupId: crew.id, userId: target.id })).error).toBeUndefined();

    const answer = await respondToCrewInvite(target.id, { inviteId: invite.id, accept: true }, actorOf(target));
    expect(answer.error).toBe("Invite not found");
    expect(await db.groupBan.count({ where: { groupId: crew.id, userId: target.id } })).toBe(1);
  });

  it("can be invited back by the owner, but not by a plain member", async () => {
    const { crew, owner, member, target } = await crewOfThree();
    await kickMember(owner.id, { groupId: crew.id, userId: target.id });
    const input = { groupId: crew.id, invitedUserId: target.id };

    expect((await sendCrewInvite(member.id, input, actorOf(member))).error).toMatch(/Only the owner or an admin/);
    expect((await sendCrewInvite(owner.id, input, actorOf(owner))).error).toBeUndefined();
  });
});

describe("a private crew's invite code", () => {
  it("is only given to its owner and admins", async () => {
    const { crew, owner, member } = await crewOfThree();
    expect((await getCrewSummariesForUser(member.id))[0]!.inviteCode).toBe("CREW01");

    await db.group.update({ where: { id: crew.id }, data: { visibility: "PRIVATE" } });

    expect((await getCrewSummariesForUser(member.id))[0]!.inviteCode).toBeNull();
    expect((await getCrewDetailForViewer(crew.id, member.id))!.inviteCode).toBeNull();
    expect((await getCrewDetailForViewer(crew.id, owner.id))!.inviteCode).toBe("CREW01");
  });
});

describe("createGroup", () => {
  it("applies the same name rule as renaming", async () => {
    const owner = await fixtures.createUser();
    expect((await createGroup(owner.id, { name: "  " })).error).toBe("Crew name must be at least 2 characters");
    expect((await createGroup(owner.id, { name: "x".repeat(51) })).error).toBe("Crew name must be 50 characters or fewer");
  });
});

describe("a closed crew", () => {
  it("keeps showing its last sessions, and no longer notifies its members", async () => {
    const { crew, owner } = await crewOfThree();
    const closedAt = new Date(Date.now() - 900 * HOUR);
    await db.group.update({ where: { id: crew.id }, data: { closedAt } });
    // One session before closing, then more than one page (50) of them after it.
    const starts = [new Date(closedAt.getTime() - HOUR), ...Array.from({ length: 51 }, (_, i) => new Date(closedAt.getTime() + (i + 1) * 6 * HOUR))];
    const rows = starts.map((at) => ({ id: crypto.randomUUID(), at }));
    await db.drinkSession.createMany({ data: rows.map(({ id, at }) => ({ id, userId: owner.id, startedAt: at, endedAt: at })) });
    await db.drinkEntry.createMany({
      data: rows.map(({ id, at }) => ({ id, userId: owner.id, sessionId: id, drinkType: "Beer" as const, createdAt: at })),
    });

    expect((await getCrewDetailForViewer(crew.id, owner.id))!.recentSessions.map((s) => s.id)).toEqual([rows[0]!.id]);

    await createDrinkEntry(
      owner.id,
      { drinkName: null, drinkType: "Beer", venue: null, lat: null, lng: null, photoUrl: null, photoLqip: null },
      actorOf(owner)
    );
    await flushAfterCallbacks();
    expect(await db.notification.count({ where: { type: "CREW_CHECKIN" } })).toBe(0);
  });
});
