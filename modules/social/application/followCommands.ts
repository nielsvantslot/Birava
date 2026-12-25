import { db } from "@/lib/db";
import { PrismaErrors } from "@/lib/PrismaErrors";
import { ActionResultDTO, FollowUserDTO, UnfollowUserDTO } from "@/lib/dtos";
import { queueNotifications } from "@/modules/notifications/server/notify";

export async function followUser(
  followerId: string,
  input: FollowUserDTO,
  actor: { username: string; avatarUrl: string | null }
): Promise<ActionResultDTO> {
  if (followerId === input.targetUserId) return { error: "You can't follow yourself" };

  try {
    await db.follow.create({
      data: { followerId, followingId: input.targetUserId },
    });
  } catch (error) {
    // Already following: nothing to change, and nobody to notify a second time.
    if (PrismaErrors.isUniqueViolation(error)) return {};
    if (PrismaErrors.isMissingReference(error)) return { error: "User not found" };
    throw error;
  }

  queueNotifications([
    {
      userId: input.targetUserId,
      type: "FOLLOW",
      actorId: followerId,
      actorUsername: actor.username,
      actorAvatarUrl: actor.avatarUrl,
    },
  ]);
  return {};
}

export async function unfollowUser(followerId: string, input: UnfollowUserDTO): Promise<void> {
  await db.follow.deleteMany({
    where: { followerId, followingId: input.targetUserId },
  });
}
