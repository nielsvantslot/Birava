import { db } from "@/lib/db";
import { toDrinkEntry } from "@/lib/mappers";
import {
  scoreCrew,
  type CrewMemberInput,
  type CrewMemberScore,
} from "@/modules/crews/domain/crews";
import { getSessionsForUserIds } from "@/modules/sessions/server/drinkSessionQueries";
import { VENUE_SELECT } from "@/modules/venues/server/venueSelect";
import { AUTHOR_SELECT } from "@/modules/identity/server/authorSelect";
import type { DrinkSession } from "@/modules/sessions/domain/sessions";

/**
 * Just the ids of the crews a user belongs to — for scoping revalidation to
 * only that user's own crews (see drinkController.ts's revalidateDrinkPaths),
 * not for display, so it skips the member/score joins getCrewSummariesForUser
 * needs.
 */
export async function getGroupIdsForUser(userId: string): Promise<string[]> {
  const memberships = await db.groupMember.findMany({ where: { userId }, select: { groupId: true } });
  return memberships.map((m) => m.groupId);
}

const memberSelect = {
  select: {
    userId: true,
    role: true,
    joinedAt: true,
    user: AUTHOR_SELECT,
  },
} as const;

/** Earliest `joinedAt` across a crew's members — the scoring/activity window start (crew leaderboard scores "since each member joined", per CLAUDE.md). */
function earliestJoinDate(members: { joinedAt: Date }[]): Date {
  return new Date(Math.min(...members.map((m) => m.joinedAt.getTime())));
}

function toMemberInputs(
  members: {
    userId: string;
    joinedAt: Date;
    user: { username: string; avatarUrl: string | null; isDeveloper: boolean };
  }[]
): CrewMemberInput[] {
  return members.map((gm) => ({
    userId: gm.userId,
    username: gm.user.username,
    avatarUrl: gm.user.avatarUrl,
    isDeveloper: gm.user.isDeveloper,
    joinedAt: gm.joinedAt,
  }));
}

/**
 * A private crew's code is for its owner and admins only. Decided here, where
 * the crew is read, so no page or API response can hand it to a plain member.
 */
function shareableInviteCode(
  crew: { inviteCode: string; visibility: "PUBLIC" | "PRIVATE" },
  viewerRole: CrewRole
): string | null {
  return crew.visibility === "PUBLIC" || viewerRole !== "MEMBER" ? crew.inviteCode : null;
}

export type CrewSummary = {
  id: string;
  name: string;
  /** Null when this viewer may not share it, see shareableInviteCode. */
  inviteCode: string | null;
  memberCount: number;
  rank: number | null;
  closed: boolean;
};

/**
 * All of a user's crews with their rank in each. De-N+1: every crew member's
 * since-join check-ins are loaded in ONE query and scored in memory, instead
 * of a query per crew.
 */
export async function getCrewSummariesForUser(
  userId: string
): Promise<CrewSummary[]> {
  const memberships = await db.groupMember.findMany({
    where: { userId },
    include: { group: { include: { members: memberSelect } } },
    orderBy: { joinedAt: "desc" },
  });

  const allMembers = memberships.flatMap((m) => m.group.members);
  const allMemberIds = [...new Set(allMembers.map((gm) => gm.userId))];
  const rows =
    allMemberIds.length === 0
      ? []
      : await db.drinkEntry.findMany({
          where: {
            userId: { in: allMemberIds },
            createdAt: { gte: earliestJoinDate(allMembers) },
          },
          include: { venue: VENUE_SELECT },
          orderBy: { createdAt: "asc" },
        });

  const entries = rows.map(toDrinkEntry);

  return memberships.map((m) => {
    const { scores } = scoreCrew(toMemberInputs(m.group.members), entries, m.group.closedAt);
    const rank = 1 + scores.findIndex((s) => s.userId === userId);
    return {
      id: m.group.id,
      name: m.group.name,
      inviteCode: shareableInviteCode(m.group, m.role),
      memberCount: m.group.members.length,
      rank: rank > 0 ? rank : null,
      closed: !!m.group.closedAt,
    };
  });
}

export type CrewRole = "OWNER" | "ADMIN" | "MEMBER";

export type CrewMemberInfo = {
  userId: string;
  username: string;
  avatarUrl: string | null;
  isDeveloper: boolean;
  role: CrewRole;
};

export type BannedCrewMember = {
  userId: string;
  username: string;
  avatarUrl: string | null;
  isDeveloper: boolean;
};

export type CrewDetail = {
  id: string;
  name: string;
  /** Null when this viewer may not share it, see shareableInviteCode. */
  inviteCode: string | null;
  createdAt: string; // ISO
  closedAt: string | null; // ISO
  ownerId: string;
  visibility: "PUBLIC" | "PRIVATE";
  /** The viewer's own role in this crew — drives which settings/actions they see. */
  viewerRole: CrewRole;
  memberCount: number;
  members: CrewMemberInfo[];
  bannedMembers: BannedCrewMember[];
  scores: CrewMemberScore[];
  recentSessions: DrinkSession[];
};

/**
 * The board's "recent sessions" — real, DB-backed DrinkSession rows, not
 * groupIntoSessions()'s in-memory recomputation. A session's id is
 * permanent from creation and can drift from what that recomputation would
 * derive after a backdated check-in triggers a merge/split (CLAUDE.md's
 * locked session-id invariant) — this page links to `/sessions/[id]`, so it
 * must go through the stored id, unlike scoreCrew()'s own `recentSessions`
 * (aggregate-only, never exposed as a link, still fine to compute in-memory
 * for pure/tested scoring).
 *
 * Overfetches past the eventual 4-item slice since some fetched sessions
 * won't overlap a given member's crew window and get filtered out below.
 */
async function getRecentCrewSessions(
  members: CrewMemberInput[],
  closedAt: Date | null
): Promise<DrinkSession[]> {
  const joinedAt = new Map(members.map((m) => [m.userId, m.joinedAt]));
  const cutoff = closedAt ?? new Date();

  // A single global top-N across every member (not per-member) means one
  // prolific member's sessions can crowd out a quieter member's entirely
  // before the join-date filter below even runs. Raised from 20 to 50 as a
  // pragmatic mitigation, not a full fix — a per-member-fair pagination
  // would need getSessionsForUserIds itself to support a per-user limit,
  // which it doesn't today.
  const sessions = await getSessionsForUserIds(members.map((m) => m.userId), {
    limit: 50,
    // In the query, not only in the filter below: otherwise a crew closed 50
    // sessions ago would fetch nothing but sessions the filter throws away.
    startedAtOrBefore: closedAt ?? undefined,
  });
  return sessions
    .filter((s) => {
      const joined = joinedAt.get(s.userId);
      // Requires the session to have STARTED after joining, not just
      // overlapped the join date (the previous `end >= joined` check let a
      // session a member started before joining — with check-ins the
      // leaderboard correctly never scores — still render here in full,
      // including those pre-join check-ins: the same session's stats
      // disagreed between the leaderboard and this activity feed).
      return joined !== undefined && new Date(s.start) <= cutoff && new Date(s.start) >= joined;
    })
    .slice(0, 4);
}

/** A crew's board for a viewer who must be a member — otherwise null (→ 404). */
export async function getCrewDetailForViewer(
  crewId: string,
  viewerId: string
): Promise<CrewDetail | null> {
  const crew = await db.group.findUnique({
    where: { id: crewId },
    include: { members: memberSelect },
  });
  if (!crew) return null;
  const viewer = crew.members.find((m) => m.userId === viewerId);
  if (!viewer) return null;

  const members = toMemberInputs(crew.members);
  const earliest = earliestJoinDate(members);
  const [entryRows, recentSessions, bans] = await Promise.all([
    db.drinkEntry.findMany({
      where: {
        userId: { in: members.map((m) => m.userId) },
        createdAt: { gte: earliest, ...(crew.closedAt ? { lte: crew.closedAt } : {}) },
      },
      orderBy: { createdAt: "asc" },
      include: { venue: VENUE_SELECT },
    }),
    getRecentCrewSessions(members, crew.closedAt),
    db.groupBan.findMany({
      where: { groupId: crewId },
      include: { user: AUTHOR_SELECT },
    }),
  ]);
  const { scores } = scoreCrew(members, entryRows.map(toDrinkEntry), crew.closedAt);

  return {
    id: crew.id,
    name: crew.name,
    inviteCode: shareableInviteCode(crew, viewer.role),
    createdAt: crew.createdAt.toISOString(),
    closedAt: crew.closedAt ? crew.closedAt.toISOString() : null,
    ownerId: crew.ownerId,
    visibility: crew.visibility,
    viewerRole: viewer.role,
    memberCount: crew.members.length,
    members: crew.members.map((m) => ({
      userId: m.userId,
      username: m.user.username,
      avatarUrl: m.user.avatarUrl,
      isDeveloper: m.user.isDeveloper,
      role: m.role,
    })),
    // Only the owner can lift a removal, so only the owner is told who was removed.
    bannedMembers: (viewer.role === "OWNER" ? bans : []).map((b) => ({
      userId: b.userId,
      username: b.user.username,
      avatarUrl: b.user.avatarUrl,
      isDeveloper: b.user.isDeveloper,
    })),
    scores,
    recentSessions,
  };
}
