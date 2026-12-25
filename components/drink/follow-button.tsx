"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { UserCheck, UserPlus } from "lucide-react";
import { cn } from "@/lib/utils";
import { ActionCaller } from "@/lib/gateway/ActionCaller";
import { StalePages } from "@/lib/routes/StalePages";
import { invalidateCachedPages } from "@/lib/swCache";
import { showToast } from "@/components/ui/toast-pill";
import { followUser, unfollowUser } from "@/modules/social/actions/socialController";

interface FollowButtonProps {
  targetUserId: string;
  targetUsername: string;
  initialIsFollowing: boolean;
  className?: string;
}

export function FollowButton({
  targetUserId,
  targetUsername,
  initialIsFollowing,
  className,
}: FollowButtonProps) {
  const [isFollowing, setIsFollowing] = useState(initialIsFollowing);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const handleClick = () => {
    const next = !isFollowing;
    setIsFollowing(next); // optimistic
    startTransition(async () => {
      const result = await ActionCaller.run(() =>
        next ? followUser({ targetUserId }) : unfollowUser({ targetUserId })
      );
      if (result.error) {
        setIsFollowing(!next);
        showToast(result.error);
        return;
      }
      // Refresh so the server-rendered follower/following counts update.
      invalidateCachedPages(StalePages.afterFollowChange(targetUsername));
      router.refresh();
    });
  };

  return (
    <button
      type="button"
      className={cn("btn", isFollowing ? "btn-ghost" : "btn-primary", className)}
      onClick={handleClick}
      disabled={isPending}
    >
      {isFollowing ? (
        <>
          <UserCheck className="h-3.5 w-3.5 mr-1" />
          Following
        </>
      ) : (
        <>
          <UserPlus className="h-3.5 w-3.5 mr-1" />
          Follow
        </>
      )}
    </button>
  );
}
