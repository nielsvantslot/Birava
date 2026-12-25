import { PrismaErrors } from "@/lib/PrismaErrors";
import { ApiError } from "@/lib/gateway/ApiError";
import { randomUUID } from "crypto";
import type { DrinkEntry as DrinkEntryRow, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { BestEffort } from "@/lib/logging/BestEffort";
import { LoggerFactory } from "@/lib/logging/LoggerFactory";
import { newlyEarnedAchievements } from "@/modules/achievements/domain/achievements";
import { SESSION_GAP_MS, MAX_BACKDATE_MS } from "@/modules/sessions/domain/sessions";
import { getUserTimeZone } from "@/lib/timezone";
import { drinkPhotoService } from "@/modules/media/server/photoUpload";
import { shareImageCache } from "@/modules/sessions";
import { getFollowerIds } from "@/modules/social/server/followQueries";
import { queueNotifications, type NotificationEvent } from "@/modules/notifications/server/notify";
import { resolveVenueId } from "@/modules/venues";
import { VENUE_SELECT } from "@/modules/venues/server/venueSelect";
import {
  ActionResultDTO,
  AddDrinkResultDTO,
  CreateDrinkEntryDTO,
  DeleteDrinkEntryDTO,
  UpdateDrinkEntryDTO,
} from "@/lib/dtos";

type Tx = Prisma.TransactionClient;

const logger = LoggerFactory.create("checkins");
const afterCommit = new BestEffort(logger);

/**
 * createDrinkEntry is a "use server" action — createdAt is attacker-supplied
 * input from any authenticated caller, not just the offline-sync flow that
 * legitimately needs it. Future/too-old values fall back to now() rather
 * than being trusted, since achievements/streaks would otherwise be
 * gameable by backdating freely.
 */
function resolveCreatedAt(clientCreatedAt: number | null | undefined): Date {
  const now = Date.now();
  if (clientCreatedAt == null) return new Date(now);
  const withinTrustWindow = clientCreatedAt <= now && clientCreatedAt >= now - MAX_BACKDATE_MS;
  return new Date(withinTrustWindow ? clientCreatedAt : now);
}

/** Clears a share-image cache pair in an update's `data`, in place. */
const CLEAR_SHARE_IMAGE_CACHE = {
  shareImageOpaqueUrl: null,
  shareImageTransparentUrl: null,
} as const;

/**
 * Merges two sessions a backdated check-in bridges — the earlier one
 * (`survivorId`) survives and absorbs the later (`loserId`). Returns the loser's
 * cached share-image URLs, which the caller deletes once the transaction commits.
 */
async function mergeSessions(
  tx: Tx,
  survivorId: string,
  loserId: string
): Promise<{ sessionId: string; isNewSession: boolean; orphanedShareImageUrls: string[] }> {
  // Everything in this first wave is mutually independent — none reads a
  // value another produces, so they run concurrently on the same tx
  // connection (the same pattern already used above for prev/next) instead
  // of one sequential round trip apiece. The Cheer read covers both
  // sessions at once (partitioned in JS below) rather than two separate
  // finds. Reassigning Comment/Notification here, ahead of the delete
  // below, matters: Comment is FK'd to DrinkSession with onDelete: Cascade,
  // so without reassigning it first it would be silently deleted along
  // with the loser row, even though the check-ins it's about are still
  // very much alive (now under the survivor's id). Notification isn't an
  // FK (frozen-at-write-time by design) so it can't violate a constraint
  // either way, but leaving it pointed at a session that's about to stop
  // existing would 404 an otherwise-valid link.
  const [loser, survivor, cheerRows] = await Promise.all([
    tx.drinkSession.findUniqueOrThrow({ where: { id: loserId } }),
    tx.drinkSession.findUniqueOrThrow({ where: { id: survivorId }, select: { name: true } }),
    tx.cheer.findMany({
      where: { sessionId: { in: [loserId, survivorId] } },
      select: { sessionId: true, userId: true },
    }),
    tx.drinkEntry.updateMany({ where: { sessionId: loserId }, data: { sessionId: survivorId } }),
    tx.comment.updateMany({ where: { sessionId: loserId }, data: { sessionId: survivorId } }),
    tx.notification.updateMany({ where: { entryId: loserId }, data: { entryId: survivorId } }),
  ]);

  const loserCheerUserIds = cheerRows.filter((c) => c.sessionId === loserId).map((c) => c.userId);
  const survivorCheerUserIds = new Set(
    cheerRows.filter((c) => c.sessionId === survivorId).map((c) => c.userId)
  );
  // If the same user cheered both sessions, reassigning would collide on
  // the (sessionId, userId) primary key — drop the loser's copy rather
  // than double-count what's really the same cheer.
  const colliding = loserCheerUserIds.filter((id) => survivorCheerUserIds.has(id));
  const clear = loserCheerUserIds.filter((id) => !survivorCheerUserIds.has(id));

  // Second wave: the two Cheer cleanup calls target disjoint user-id sets
  // (colliding vs. clear) so they can't conflict with each other, and the
  // survivor's endedAt bump touches a different table entirely — all three
  // run concurrently rather than one after another.
  await Promise.all([
    colliding.length > 0
      ? tx.cheer.deleteMany({ where: { sessionId: loserId, userId: { in: colliding } } })
      : null,
    clear.length > 0
      ? tx.cheer.updateMany({ where: { sessionId: loserId, userId: { in: clear } }, data: { sessionId: survivorId } })
      : null,
    tx.drinkSession.update({
      where: { id: survivorId },
      data: { endedAt: loser.endedAt, name: survivor.name ?? loser.name, ...CLEAR_SHARE_IMAGE_CACHE },
    }),
  ]);

  // Must be last: everything above that could still reference loserId
  // (Cheer/Comment/Notification reassignment) has already landed, so the
  // cascade this delete triggers has nothing left to sweep up.
  await tx.drinkSession.delete({ where: { id: loserId } });
  // The loser row is gone for good — its own cached render (if any) is
  // never regenerated in place, unlike ordinary invalidation, so it's
  // worth actually deleting rather than leaving it orphaned in storage.
  const orphanedShareImageUrls = [loser.shareImageOpaqueUrl, loser.shareImageTransparentUrl].filter(
    (url): url is string => !!url
  );
  return { sessionId: survivorId, isNewSession: false, orphanedShareImageUrls };
}

/**
 * A new session takes its anchor check-in's id, unless that id is already a
 * session's. A session keeps its id for good, even after its anchor is no
 * longer the first check-in in it (backdating) or has left it (a split), so
 * the anchor's id can be in use and reusing it would fail the whole write.
 */
async function mintSessionId(tx: Tx, anchorEntryId: string): Promise<string> {
  const taken = await tx.drinkSession.findUnique({ where: { id: anchorEntryId }, select: { id: true } });
  return taken ? randomUUID() : anchorEntryId;
}

/**
 * Places a new check-in into whichever session it belongs to — attaching to
 * the session before or after it, merging two sessions it bridges, or
 * starting a new one — and returns that session's id. Doesn't create the
 * DrinkEntry itself: the caller does that with `entryId` once any
 * DrinkSession bookkeeping here has settled.
 *
 * Insertion (unlike deletion) never needs to re-derive a session's bounds
 * from scratch: since createdAt is clamped, and `prev`/`next` are always the
 * entries immediately bordering it, each case below has a closed-form bounds
 * update (or none) rather than needing a full re-aggregate.
 */
async function assignSessionForNewEntry(
  tx: Tx,
  userId: string,
  entryId: string,
  createdAt: Date
): Promise<{ sessionId: string; isNewSession: boolean; orphanedShareImageUrls: string[] }> {
  const time = createdAt.getTime();

  const [prev, next] = await Promise.all([
    tx.drinkEntry.findFirst({
      where: { userId, createdAt: { lte: createdAt } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true, sessionId: true },
    }),
    tx.drinkEntry.findFirst({
      where: { userId, createdAt: { gt: createdAt } },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true, sessionId: true },
    }),
  ]);

  const prevInGap = prev !== null && time - prev.createdAt.getTime() <= SESSION_GAP_MS;
  const nextInGap = next !== null && next.createdAt.getTime() - time <= SESSION_GAP_MS;

  if (prev && next && prevInGap && nextInGap && prev.sessionId !== next.sessionId) {
    return mergeSessions(tx, prev.sessionId, next.sessionId);
  }

  if (prev && prevInGap) {
    // Either only prev is in range (prev's session's last entry, extend
    // endedAt), or both are and they're the same session (inserting into
    // its middle — bounds already cover this entry, nothing to update).
    // Either way this session gained an entry, so its cached share image
    // (if any) is stale regardless of which sub-case this is.
    const sessionId = prev.sessionId;
    await tx.drinkSession.update({
      where: { id: sessionId },
      data: { ...(!nextInGap ? { endedAt: createdAt } : {}), ...CLEAR_SHARE_IMAGE_CACHE },
    });
    return { sessionId, isNewSession: false, orphanedShareImageUrls: [] };
  }

  if (next && nextInGap) {
    // next's session's first entry — extend startedAt. The session's id
    // stays put even though this entry is now chronologically first: id
    // stability for existing links matters more than "id = literally the
    // first entry" being true 100% of the time.
    const sessionId = next.sessionId;
    await tx.drinkSession.update({
      where: { id: sessionId },
      data: { startedAt: createdAt, ...CLEAR_SHARE_IMAGE_CACHE },
    });
    return { sessionId, isNewSession: false, orphanedShareImageUrls: [] };
  }

  const sessionId = await mintSessionId(tx, entryId);
  await tx.drinkSession.create({ data: { id: sessionId, userId, startedAt: createdAt, endedAt: createdAt } });
  return { sessionId, isNewSession: true, orphanedShareImageUrls: [] };
}

type AchievementBaselineRow = {
  userId: string;
  createdAt: Date;
  drinkType: DrinkEntryRow["drinkType"];
  venue: { name: string | null } | null;
};

type CreatedEntry = DrinkEntryRow & { venue: { name: string | null } | null };

type CreateTxResult =
  | {
      entry: CreatedEntry;
      before: AchievementBaselineRow[];
      isNewSession: boolean;
      orphanedShareImageUrls: string[];
      replay: false;
    }
  | {
      entry: CreatedEntry;
      before: [];
      isNewSession: false;
      orphanedShareImageUrls: [];
      replay: true;
    };

/**
 * The pre-write snapshot the achievement diff compares against, read once
 * *after* the advisory lock, not before the transaction opens — the "after"
 * set is provably "before + the new row", so there's no need for a second
 * full-table scan, but reading it before the lock let two concurrent
 * check-ins for the same user (an offline sync burst flushing several at
 * once) both see the same pre-write achievement snapshot, both independently
 * compute newlyEarnedAchievements as "just crossed the threshold", and both
 * fire the same "Achievement Unlocked" notification for something that
 * should only ever fire once. Can't use getDrinkHistory's 60s cache here
 * regardless (it needs fresh pre-write state).
 *
 * Two bounded reads instead of one unconditional full-history scan: every
 * achievement only ever cares about *distinct* drink types (≤4 total,
 * `distinct` pushes that dedup to the DB) or venue/week state, which by
 * construction only venued check-ins can contribute to (see
 * achievements.ts's aggregate(), which skips any entry with no venue) — so
 * check-ins with neither a new type nor a venue don't need to be read at
 * all. A user who's logged thousands of check-ins over years no longer pays
 * for a full-table scan on every single one just to answer "have all 4
 * types been seen" and "which venues, in which weeks".
 */
async function readAchievementBaseline(tx: Tx, userId: string, createdAt: Date): Promise<AchievementBaselineRow[]> {
  const [distinctTypes, venuedBefore] = await Promise.all([
    tx.drinkEntry.findMany({
      where: { userId },
      distinct: ["drinkType"],
      select: { drinkType: true },
    }),
    tx.drinkEntry.findMany({
      where: { userId, venueId: { not: null } },
      select: { createdAt: true, drinkType: true, venue: { select: { name: true } } },
    }),
  ]);
  // Reassembled into the same shape the single full-history fetch used
  // to produce, so newlyEarnedAchievements is untouched. The synthetic
  // distinct-type rows carry no venue, so aggregate()/getLocalLegendVenue
  // (which both skip any entry with no venue) treat them as contributing to
  // drink_type only — their created_at is a dead field for that reason and
  // reuses this check-in's own timestamp rather than a fake one.
  return [
    ...distinctTypes.map((t) => ({ userId, createdAt, drinkType: t.drinkType, venue: null })),
    ...venuedBefore.map((e) => ({ userId, createdAt: e.createdAt, drinkType: e.drinkType, venue: e.venue })),
  ];
}

/**
 * The create write itself, inside the caller's transaction: lock, replay
 * check, achievement baseline, session placement, venue resolution, insert.
 */
async function insertCheckin(
  tx: Tx,
  userId: string,
  entryId: string,
  createdAt: Date,
  input: CreateDrinkEntryDTO
): Promise<CreateTxResult> {
  // Session assignment is read-then-write (find neighbours, then attach/
  // merge/create) with no row locking of its own — two concurrent
  // creates for the same user (double-submit, two tabs/devices) could
  // each see the same "no session yet" state and each create their own,
  // instead of one correctly attaching to the other. A transaction-scoped
  // advisory lock keyed by userId serializes session mutations per user
  // (auto-released at commit/rollback) without blocking other users.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;

  // Idempotency check, inside the same advisory-locked transaction: a
  // retried sync (client timeout where the server actually committed, or
  // two tabs flushing the same queued entry at once) reaches this same
  // entryId a second time. The lock above already serializes this against
  // the original attempt, so whichever request commits first "wins" the
  // create and every later one just finds it here and replays the
  // original result instead of re-running session assignment (which
  // would otherwise see its own already-created entry as a neighbour and
  // corrupt the session bounds it's trying to compute).
  //
  // Scoped to { id, userId }, not id alone — clientId is attacker-
  // reachable input (addDrink is a "use server" export, a real POST
  // endpoint, not just the offline queue's own caller), and DrinkEntry
  // ids are visible to other users via shareable /sessions/[id] links. An
  // id-only lookup would let a caller pass another user's real entry id
  // as clientId and get back a "replay" of that entry — discarding their
  // own submitted drink/venue/photo with no error, and describing
  // someone else's row as if it were their own.
  const existingEntry = await tx.drinkEntry.findFirst({
    where: { id: entryId, userId },
    include: { venue: VENUE_SELECT },
  });
  if (existingEntry) {
    return {
      entry: existingEntry,
      before: [],
      isNewSession: false,
      orphanedShareImageUrls: [],
      replay: true,
    };
  }

  const before = await readAchievementBaseline(tx, userId, createdAt);
  const assignment = await assignSessionForNewEntry(tx, userId, entryId, createdAt);
  const venueId = await resolveVenueId(tx, userId, input.venue, input.lat, input.lng);
  const entry = await tx.drinkEntry.create({
    data: {
      id: entryId,
      userId,
      sessionId: assignment.sessionId,
      drinkName: input.drinkName,
      drinkType: input.drinkType,
      venueId,
      photoUrl: input.photoUrl,
      photoLqip: input.photoLqip,
      createdAt,
    },
    include: { venue: VENUE_SELECT },
  });
  return {
    entry,
    before,
    isNewSession: assignment.isNewSession,
    orphanedShareImageUrls: assignment.orphanedShareImageUrls,
    replay: false,
  };
}

/** Who to tell about a freshly committed check-in: achievements, followers (new session), crew-mates (new session). */
async function collectCreateEvents(
  userId: string,
  actor: { username: string; avatarUrl: string | null },
  sessionId: string,
  isNewSession: boolean,
  newlyEarned: { label: string }[]
): Promise<NotificationEvent[]> {
  const events: NotificationEvent[] = newlyEarned.map((a) => ({
    userId,
    type: "ACHIEVEMENT",
    achievementLabel: a.label,
  }));
  if (!isNewSession) return events;

  const followerIds = await getFollowerIds(userId);
  events.push(
    ...followerIds.map((followerId) => ({
      userId: followerId,
      type: "SESSION_START" as const,
      actorId: userId,
      actorUsername: actor.username,
      actorAvatarUrl: actor.avatarUrl,
      // The session's id, not the entry's own id — they only coincide
      // when this check-in started a brand-new session (always true
      // here), but Notification.entryId is what /sessions/[id] links use.
      entryId: sessionId,
    }))
  );

  // A closed crew no longer counts check-ins, so its members aren't told about them either.
  const memberships = await db.groupMember.findMany({
    where: { userId, group: { closedAt: null } },
    select: { groupId: true, group: { select: { name: true } } },
  });
  if (memberships.length > 0) {
    const groupIds = memberships.map((m) => m.groupId);
    const otherMembers = await db.groupMember.findMany({
      where: { groupId: { in: groupIds }, userId: { not: userId } },
      select: { userId: true, groupId: true },
    });
    const groupNames = new Map(memberships.map((m) => [m.groupId, m.group.name]));
    events.push(
      ...otherMembers.map((m) => ({
        userId: m.userId,
        type: "CREW_CHECKIN" as const,
        actorId: userId,
        actorUsername: actor.username,
        actorAvatarUrl: actor.avatarUrl,
        // The session's id — this check-in may have attached to an
        // existing session rather than started a new one, in which case
        // created.id itself isn't a valid /sessions/[id] target.
        entryId: sessionId,
        groupId: m.groupId,
        groupName: groupNames.get(m.groupId),
      }))
    );
  }
  return events;
}

async function removeShareImages(urls: string[]): Promise<void> {
  await afterCommit.run("share image cleanup", () => Promise.all(urls.map((url) => shareImageCache.remove(url))));
}

const INVALID_PHOTO_ERROR = "That photo isn't valid. Pick it again.";

export async function createDrinkEntry(
  userId: string,
  input: CreateDrinkEntryDTO,
  actor: { username: string; avatarUrl: string | null }
): Promise<AddDrinkResultDTO> {
  if (input.photoUrl && !drinkPhotoService.isIssuedUrl(input.photoUrl, userId)) {
    return { error: INVALID_PHOTO_ERROR };
  }

  const tz = await getUserTimeZone();

  const createdAt = resolveCreatedAt(input.createdAt);
  // A client-supplied id (the offline queue's own idempotency key, see
  // CreateDrinkEntryDTO.clientId) is reused verbatim as the DrinkEntry's own
  // id rather than always minting a fresh one, so a retried sync lands on
  // exactly the same row instead of a new one.
  const entryId = input.clientId ?? randomUUID();

  let result: CreateTxResult;
  try {
    result = await db.$transaction((tx) => insertCheckin(tx, userId, entryId, createdAt, input));
  } catch (error) {
    logger.error("saving a check-in failed", { userId, error });
    // The id is taken by someone else's check-in: no retry will ever change that.
    if (PrismaErrors.isUniqueViolation(error)) return { error: "Failed to save check-in." };
    // With a code, not a bare `{ error }`: the offline queue must see "not now" and retry, not give the check-in up.
    throw ApiError.upstream("Failed to save check-in.");
  }
  await removeShareImages(result.orphanedShareImageUrls);
  const { entry: created, before, isNewSession } = result;

  // A replay of an already-committed create: achievements/notifications
  // already fired for the original attempt, and the baseline was never read
  // (see insertCheckin), so there's nothing left to do beyond handing back
  // the same success shape the original caller got.
  if (result.replay) {
    return { achievementUnlocked: false, id: created.id, revalidatedPaths: [`/sessions/${created.sessionId}`] };
  }

  const beforeEntries = before.map((e) => ({
    user_id: e.userId,
    created_at: e.createdAt.toISOString(),
    drink_type: e.drinkType,
    venue: e.venue?.name ?? null,
  }));
  // The stored venue's name, not the typed one: "café gollem" resolves to the
  // existing "Café Gollem", and the achievement rules compare names exactly.
  const afterEntry = {
    user_id: created.userId,
    created_at: created.createdAt.toISOString(),
    drink_type: created.drinkType,
    venue: created.venue?.name ?? null,
  };
  const newlyEarned = newlyEarnedAchievements(beforeEntries, afterEntry, tz);

  await afterCommit.run("queueing check-in notifications", async () =>
    queueNotifications(await collectCreateEvents(userId, actor, created.sessionId, isNewSession, newlyEarned))
  );

  return {
    achievementUnlocked: newlyEarned.length > 0,
    id: created.id,
    revalidatedPaths: [`/sessions/${created.sessionId}`],
  };
}

export async function updateDrinkEntry(
  userId: string,
  input: UpdateDrinkEntryDTO
): Promise<ActionResultDTO> {
  // Keeping the photo the row already has is always fine; any other URL must be one we issued to this user.
  if (input.photoUrl && !drinkPhotoService.isIssuedUrl(input.photoUrl, userId)) {
    const stored = await db.drinkEntry.findFirst({ where: { id: input.id, userId }, select: { photoUrl: true } });
    if (stored?.photoUrl !== input.photoUrl) return { error: INVALID_PHOTO_ERROR };
  }

  let existing: { photoUrl: string | null; sessionId: string } | null = null;

  try {
    const result = await db.$transaction(async (tx) => {
      // A concurrent createDrinkEntry can merge this entry's session into
      // another one (and delete the old session row) between a read taken
      // before this transaction opens and this transaction's own writes —
      // the same per-user advisory lock createDrinkEntry/deleteDrinkEntry
      // already use serializes that against this edit, but only if the
      // sessionId is read *after* acquiring it, inside this transaction.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;

      const current = await tx.drinkEntry.findFirst({
        where: { id: input.id, userId },
        select: { photoUrl: true, sessionId: true },
      });
      if (!current) return null;

      const venueId = await resolveVenueId(tx, userId, input.venue, input.lat, input.lng);
      await tx.drinkEntry.updateMany({
        where: { id: input.id, userId },
        data: {
          drinkName: input.drinkName,
          drinkType: input.drinkType,
          venueId,
          photoUrl: input.photoUrl,
          photoLqip: input.photoLqip,
        },
      });
      // Any of the edited fields can change what the share card would show
      // (title, venue line, route, hero photo fallback) — invalidate rather
      // than track exactly which ones did.
      await tx.drinkSession.update({
        where: { id: current.sessionId },
        data: CLEAR_SHARE_IMAGE_CACHE,
      });
      return current;
    });
    if (!result) return { error: "Check-in not found" };
    existing = result;
  } catch (error) {
    logger.error("updating a check-in failed", { userId, entryId: input.id, error });
    return { error: "Failed to update check-in." };
  }

  const replacedPhotoUrl = existing.photoUrl;
  if (replacedPhotoUrl && replacedPhotoUrl !== input.photoUrl) {
    await afterCommit.run("replaced photo cleanup", () => drinkPhotoService.remove(replacedPhotoUrl, userId));
  }

  return { revalidatedPaths: [`/sessions/${existing.sessionId}`] };
}

/**
 * Re-derives a session's membership after one of its check-ins is deleted.
 * Removing a middle entry can expose a >4h gap between its former
 * neighbours, splitting one session into two — so (unlike insertion) this
 * needs to re-cluster from scratch rather than a closed-form bounds update.
 * The earliest resulting cluster keeps the original session id (so existing
 * comments/cheers/links stay attached to whichever entries are still
 * chronologically anchored there); later clusters mint fresh ids.
 */
async function reclusterSessionAfterDelete(
  tx: Tx,
  userId: string,
  sessionId: string
): Promise<string[]> {
  const remaining = await tx.drinkEntry.findMany({
    where: { sessionId },
    orderBy: { createdAt: "asc" },
    select: { id: true, createdAt: true },
  });

  if (remaining.length === 0) {
    const deleted = await tx.drinkSession.delete({ where: { id: sessionId } });
    // This row is gone for good — its cached render (if any) never gets
    // regenerated in place, so it's worth deleting rather than orphaning.
    return [deleted.shareImageOpaqueUrl, deleted.shareImageTransparentUrl].filter(
      (url): url is string => !!url
    );
  }

  const clusters: (typeof remaining)[] = [];
  let current: typeof remaining = [];
  for (const entry of remaining) {
    const prev = current[current.length - 1];
    if (prev && entry.createdAt.getTime() - prev.createdAt.getTime() > SESSION_GAP_MS) {
      clusters.push(current);
      current = [];
    }
    current.push(entry);
  }
  clusters.push(current);

  // Every cluster is non-empty and `clusters` has at least one entry.
  const [first, ...rest] = clusters as [typeof remaining, ...(typeof remaining)[]];
  await tx.drinkSession.update({
    where: { id: sessionId },
    data: {
      startedAt: first[0]!.createdAt,
      endedAt: first[first.length - 1]!.createdAt,
      ...CLEAR_SHARE_IMAGE_CACHE,
    },
  });

  for (const cluster of rest) {
    const newSessionId = await mintSessionId(tx, cluster[0]!.id);
    // A freshly created row — no cache to invalidate.
    await tx.drinkSession.create({
      data: {
        id: newSessionId,
        userId,
        startedAt: cluster[0]!.createdAt,
        endedAt: cluster[cluster.length - 1]!.createdAt,
      },
    });
    await tx.drinkEntry.updateMany({
      where: { id: { in: cluster.map((e) => e.id) } },
      data: { sessionId: newSessionId },
    });
  }

  return [];
}

export async function deleteDrinkEntry(
  userId: string,
  input: DeleteDrinkEntryDTO
): Promise<ActionResultDTO> {
  let entry: { photoUrl: string | null; sessionId: string } | null = null;
  let orphanedShareImageUrls: string[] = [];
  try {
    const result = await db.$transaction(async (tx) => {
      // Same per-user serialization as createDrinkEntry's lock, and the same
      // key, so a concurrent create/delete pair for one user also serializes
      // against each other, not just delete-vs-delete. The entry (and its
      // sessionId) must be read *after* acquiring this lock, inside this
      // transaction — reading it beforehand let a concurrent createDrinkEntry
      // merge/delete this entry's session out from under a stale sessionId,
      // making reclusterSessionAfterDelete's own delete/update below throw on
      // an already-gone row and roll back the delete the user actually asked
      // for.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;

      const current = await tx.drinkEntry.findFirst({
        where: { id: input.id, userId },
        select: { photoUrl: true, sessionId: true },
      });
      if (!current) return null;

      await tx.drinkEntry.deleteMany({ where: { id: input.id, userId } });
      const urls = await reclusterSessionAfterDelete(tx, userId, current.sessionId);
      return { entry: current, orphanedShareImageUrls: urls };
    });
    if (!result) return {};
    entry = result.entry;
    orphanedShareImageUrls = result.orphanedShareImageUrls;
  } catch (error) {
    logger.error("deleting a check-in failed", { userId, entryId: input.id, error });
    return { error: "Failed to delete check-in." };
  }

  const deletedPhotoUrl = entry.photoUrl;
  if (deletedPhotoUrl) {
    await afterCommit.run("deleted photo cleanup", () => drinkPhotoService.remove(deletedPhotoUrl, userId));
  }
  await removeShareImages(orphanedShareImageUrls);

  return { revalidatedPaths: [`/sessions/${entry.sessionId}`] };
}
