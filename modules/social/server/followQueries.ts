import { db } from "@/lib/db";
import { UserSummaryMapper } from "@/lib/mappers";
import { FollowCountsDTO, UserSummaryDTO } from "@/lib/dtos";
import { AUTHOR_SELECT } from "@/modules/identity/server/authorSelect";
import { VISIBLE_USER_WHERE } from "@/modules/identity/server/userVisibility";

/** Full user rows (not just ids) of everyone following `userId`, most recent first. */
export async function getFollowers(userId: string): Promise<UserSummaryDTO[]> {
  const follows = await db.follow.findMany({
    where: { followingId: userId, follower: VISIBLE_USER_WHERE },
    select: { follower: AUTHOR_SELECT },
    orderBy: { createdAt: "desc" },
  });
  return follows.map((f) => UserSummaryMapper.toDTO(f.follower));
}

/** Full user rows (not just ids) of everyone `userId` follows, most recent first. */
export async function getFollowing(userId: string): Promise<UserSummaryDTO[]> {
  const follows = await db.follow.findMany({
    where: { followerId: userId, following: VISIBLE_USER_WHERE },
    select: { following: AUTHOR_SELECT },
    orderBy: { createdAt: "desc" },
  });
  return follows.map((f) => UserSummaryMapper.toDTO(f.following));
}

export async function getFollowCounts(profileId: string): Promise<FollowCountsDTO> {
  const [followers, following] = await Promise.all([
    db.follow.count({ where: { followingId: profileId, follower: VISIBLE_USER_WHERE } }),
    db.follow.count({ where: { followerId: profileId, following: VISIBLE_USER_WHERE } }),
  ]);
  return { followers, following };
}

/** Excludes anyone mid-GDPR-erasure — their sessions stop showing up in others' feeds for the whole grace period, not just after the purge. */
export async function getFollowingIds(userId: string): Promise<string[]> {
  const follows = await db.follow.findMany({
    where: { followerId: userId, following: VISIBLE_USER_WHERE },
    select: { followingId: true },
  });
  return follows.map((f) => f.followingId);
}

/** Ids of users who follow `userId` (the inverse of getFollowingIds). */
export async function getFollowerIds(userId: string): Promise<string[]> {
  const follows = await db.follow.findMany({
    where: { followingId: userId },
    select: { followerId: true },
  });
  return follows.map((f) => f.followerId);
}

export async function isFollowing(followerId: string, targetUserId: string): Promise<boolean> {
  const follow = await db.follow.findUnique({
    where: {
      followerId_followingId: { followerId, followingId: targetUserId },
    },
  });
  return follow !== null;
}
