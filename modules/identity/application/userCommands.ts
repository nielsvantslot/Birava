import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { BestEffort } from "@/lib/logging/BestEffort";
import { LoggerFactory } from "@/lib/logging/LoggerFactory";
import { hashPassword } from "@/modules/identity/application/password";
import { avatarPhotoService } from "@/modules/media/server/avatarPhoto";
import { drinkPhotoService } from "@/modules/media/server/photoUpload";
import { shareImageCache } from "@/modules/sessions";
import { VISIBLE_USER_WHERE } from "@/modules/identity/server/userVisibility";
import {
  AccountPurgeResultDTO,
  ActionResultDTO,
  AvatarUploadResultDTO,
  CreateUserDTO,
  UpdateProfileDTO,
} from "@/lib/dtos";

const logger = LoggerFactory.create("identity");
const afterCommit = new BestEffort(logger);

/** Shared by signup and the profile form, so a rename can't produce a name signup would have refused. */
function usernameError(username: string): string | null {
  return username.length < 2 || username.length > 30 ? "Username must be between 2 and 30 characters." : null;
}

export async function createUser(input: CreateUserDTO): Promise<ActionResultDTO> {
  const username = input.username.trim();
  const email = input.email.trim().toLowerCase();
  const password = input.password;

  const invalidUsername = usernameError(username);
  if (invalidUsername) return { error: invalidUsername };

  if (!email) {
    return { error: "Email is required." };
  }

  if (password.length < 8) {
    return { error: "Password must be at least 8 characters." };
  }

  try {
    const passwordHash = await hashPassword(password);
    await db.user.create({
      data: {
        email,
        username,
        passwordHash,
      },
    });
  } catch (createError) {
    const code =
      createError instanceof Prisma.PrismaClientKnownRequestError
        ? createError.code
        : null;

    if (code === "P2002") {
      const target =
        createError instanceof Prisma.PrismaClientKnownRequestError
          ? (createError.meta?.target as string[] | undefined)?.join(",") ?? ""
          : "";

      if (target.includes("username")) {
        return { error: "That username is already taken." };
      }

      if (target.includes("email")) {
        return { error: "An account with this email already exists." };
      }
    }

    return { error: "Failed to create account. Please try again." };
  }

  return {};
}

/** Marks the first-run onboarding flow (app/onboarding) done, whether the user finished it or skipped it — either way there's nothing left to show. */
export async function completeOnboarding(userId: string): Promise<ActionResultDTO> {
  await db.user.update({
    where: { id: userId },
    data: { hasCompletedOnboarding: true },
  });
  return {};
}

export async function updateProfileUsername(
  userId: string,
  input: UpdateProfileDTO
): Promise<ActionResultDTO> {
  const username = input.username.trim();
  const invalidUsername = usernameError(username);
  if (invalidUsername) return { error: invalidUsername };

  try {
    await db.user.update({
      where: { id: userId },
      data: { username },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { error: "unique constraint" };
    }
    return { error: "Failed to update username." };
  }

  return {};
}

export async function updateProfileAvatar(
  userId: string,
  avatarUrl: string
): Promise<ActionResultDTO> {
  const existing = await db.user.findUnique({
    where: { id: userId },
    select: { avatarUrl: true },
  });

  if (existing?.avatarUrl !== avatarUrl && !avatarPhotoService.isIssuedUrl(avatarUrl, userId)) {
    return { error: "That photo isn't valid. Pick it again." };
  }

  try {
    await db.user.update({
      where: { id: userId },
      data: { avatarUrl },
    });
  } catch {
    return { error: "Failed to update profile picture." };
  }

  // Mirrors updateDrinkEntry (modules/checkins/application/drinkEntryCommands.ts) — only
  // clean up the old blob once the new one is durably saved, never before.
  const replacedUrl = existing?.avatarUrl;
  if (replacedUrl && replacedUrl !== avatarUrl) {
    await afterCommit.run("replaced avatar cleanup", () => avatarPhotoService.remove(replacedUrl, userId));
  }

  return {};
}

/**
 * The saga shared by both avatar upload routes (`app/api/uploads/avatar/route.ts`
 * for the plain path, `finalize/route.ts` for the direct-upload path): the
 * blob is already durably stored by the time this runs, so a failed DB link
 * is rolled back by deleting it — otherwise it's an orphan with nothing left
 * to reference it (see `modules/media/application/photoCleanupCommands.ts`, the backstop
 * for whatever still slips through).
 */
async function linkAvatarOrRollback(userId: string, url: string): Promise<AvatarUploadResultDTO> {
  const result = await updateProfileAvatar(userId, url);
  if (result.error) {
    await avatarPhotoService.remove(url, userId);
    return { error: result.error };
  }
  return { url };
}

/** Plain single-request upload path (local dev disk storage — see modules/media/server/storageAdapterFactory.ts). */
export async function storeAvatar(userId: string, file: File): Promise<AvatarUploadResultDTO> {
  const { url } = await avatarPhotoService.processAndStore(file, userId);
  return linkAvatarOrRollback(userId, url);
}

/** Direct-to-Blob upload path's follow-up step (production/staging — see modules/media/server/storageAdapterFactory.ts). */
export async function finalizeAvatarUpload(userId: string, rawUrl: string): Promise<AvatarUploadResultDTO> {
  const { url } = await avatarPhotoService.finalizeDirectUpload(rawUrl, userId);
  return linkAvatarOrRollback(userId, url);
}

/**
 * Transfers ownership of any crew `userId` owns to its longest-tenured
 * *not-also-pending-deletion* other member — or deletes the crew outright
 * if no such member exists — so a raw cascade delete of the User row (which
 * Group.ownerId also cascades on) never collaterally destroys other
 * members' data. The `deletionRequestedAt: null` filter on the successor
 * matters: without it, ownership could land on a member who is themselves
 * mid-grace-period, and since purgeExpiredDeletedAccounts doesn't re-derive
 * "what does this account own" from scratch, that crew would silently
 * cascade-delete when *that* member's own purge runs later — a real
 * incident this app shipped once and is fixing here. Called both from
 * requestAccountDeletion (the normal path) and defensively from
 * purgeExpiredDeletedAccounts (in case ownership was somehow reacquired
 * between request and purge).
 */
async function releaseOwnedCrews(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  const ownedGroups = await tx.group.findMany({
    where: { ownerId: userId },
    select: { id: true },
  });

  for (const group of ownedGroups) {
    const successor = await tx.groupMember.findFirst({
      where: { groupId: group.id, userId: { not: userId }, user: VISIBLE_USER_WHERE },
      orderBy: { joinedAt: "asc" },
    });

    if (!successor) {
      await tx.group.delete({ where: { id: group.id } });
      continue;
    }

    await tx.group.update({ where: { id: group.id }, data: { ownerId: successor.userId } });
    await tx.groupMember.update({
      where: { groupId_userId: { groupId: group.id, userId: successor.userId } },
      data: { role: "OWNER" },
    });
    await tx.groupMember.update({
      where: { groupId_userId: { groupId: group.id, userId } },
      data: { role: "MEMBER" },
    });
  }
}

/**
 * Starts the 7-day GDPR-erasure grace period (see prisma/schema.prisma's
 * User.deletionRequestedAt doc comment). Releases any crew this user owns
 * (releaseOwnedCrews above), logs the account out everywhere and drops its
 * push subscriptions (a signed-out device must not keep showing this
 * account's notifications). All in one transaction: a failure can't give
 * crews away without flagging the account, and a login on another device
 * can't slip a session in between the wipe and the flag. Cancelling the
 * deletion therefore needs push to be switched on again.
 */
export async function requestAccountDeletion(userId: string): Promise<ActionResultDTO> {
  await db.$transaction(async (tx) => {
    await releaseOwnedCrews(tx, userId);
    await tx.session.deleteMany({ where: { userId } });
    await tx.pushSubscription.deleteMany({ where: { userId } });
    await tx.user.update({ where: { id: userId }, data: { deletionRequestedAt: new Date() } });
  });

  return {};
}

/**
 * Reverses requestAccountDeletion — called on every login
 * (app/api/auth/login/route.ts), so the conditional check and the write
 * happen as one atomic query instead of the route reading User state
 * itself first. Returns whether a pending deletion actually existed to
 * cancel, so the caller knows whether to tell the user about it.
 */
export async function cancelAccountDeletion(userId: string): Promise<boolean> {
  const { count } = await db.user.updateMany({
    where: { id: userId, deletionRequestedAt: { not: null } },
    data: { deletionRequestedAt: null },
  });
  return count > 0;
}

// Matches scripts/backfill-photo-derivatives.ts's / photoCleanupCommands.ts's
// bounded-batch-per-run pattern — a purge involves real network calls to
// delete blobs, with no cooperative-cancellation signal if the cron's
// maxDuration is hit mid-run. Whatever's left over is still past its grace
// period on the next scheduled run, so nothing here depends on draining the
// whole backlog in one pass.
const MAX_ACCOUNTS_PURGED_PER_RUN = 25;
const DELETION_GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;

/** The stored files that belong to an account, collected before its rows are gone. */
type AccountBlobs = { photoUrls: string[]; avatarUrl: string | null; shareImageUrls: string[] };

/**
 * Erases one account's rows, or returns null when it is no longer due.
 *
 * The user row is locked first and the due check made under that lock, so
 * cancelAccountDeletion (a login) either lands before it, and nothing at all
 * happens to the account, or waits and finds the account gone. Nothing
 * irreversible may happen before that check: blobs in particular are only
 * deleted by the caller, after this commits.
 *
 * Everything else cascades from the User row (see prisma/schema.prisma), with
 * one exception: Notification.actorId is a denormalized snapshot with no FK,
 * so the erased user's name and avatar would live on in other people's
 * notification history. Those are scrubbed here. Crews were released at
 * request time already; doing it again covers one acquired since.
 */
async function eraseAccountIfStillDue(userId: string, cutoff: Date): Promise<AccountBlobs | null> {
  return db.$transaction(async (tx) => {
    const due = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "User" WHERE id = ${userId}::uuid AND "deletionRequestedAt" <= ${cutoff} FOR UPDATE`;
    if (due.length === 0) return null;

    const [user, entries, sessions] = await Promise.all([
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { avatarUrl: true } }),
      tx.drinkEntry.findMany({ where: { userId, photoUrl: { not: null } }, select: { photoUrl: true } }),
      tx.drinkSession.findMany({
        where: { userId },
        select: { shareImageOpaqueUrl: true, shareImageTransparentUrl: true },
      }),
    ]);

    await releaseOwnedCrews(tx, userId);
    await tx.notification.updateMany({
      where: { actorId: userId },
      data: { actorUsername: null, actorAvatarUrl: null },
    });
    await tx.user.delete({ where: { id: userId } });

    const isUrl = (url: string | null): url is string => url !== null;
    return {
      avatarUrl: user.avatarUrl,
      photoUrls: entries.map((e) => e.photoUrl).filter(isUrl),
      shareImageUrls: sessions.flatMap((s) => [s.shareImageOpaqueUrl, s.shareImageTransparentUrl]).filter(isUrl),
    };
  }, { timeout: 20_000 });
}

/**
 * The actual GDPR hard-delete, run on a schedule
 * (app/api/cron/purge-deleted-accounts/route.ts) for every account whose
 * requestAccountDeletion grace period has passed. Rows go first, in one
 * transaction per account; the files follow. A file that can't be deleted (or
 * a run cut off in between) is no longer referenced by any row, so
 * cleanupOrphanedBlobs removes it on a later run.
 */
export async function purgeExpiredDeletedAccounts(): Promise<AccountPurgeResultDTO> {
  const cutoff = new Date(Date.now() - DELETION_GRACE_PERIOD_MS);
  const dueAccounts = await db.user.findMany({
    where: { deletionRequestedAt: { lte: cutoff } },
    select: { id: true },
    take: MAX_ACCOUNTS_PURGED_PER_RUN,
  });

  let processed = 0;
  let failed = 0;

  for (const { id } of dueAccounts) {
    try {
      const blobs = await eraseAccountIfStillDue(id, cutoff);
      if (!blobs) continue;
      processed++;
      await afterCommit.run("erased account file cleanup", () =>
        Promise.all([
          ...blobs.photoUrls.map((url) => drinkPhotoService.remove(url, id)),
          ...blobs.shareImageUrls.map((url) => shareImageCache.remove(url)),
          ...(blobs.avatarUrl ? [avatarPhotoService.remove(blobs.avatarUrl, id)] : []),
        ])
      );
    } catch (error) {
      // One account's failure shouldn't abort the rest of the batch: it is
      // still past its grace period and gets picked up on the next run.
      logger.error("erasing an account failed", { userId: id, error });
      failed++;
    }
  }

  return { processed, failed };
}
