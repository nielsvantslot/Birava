"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ActionCaller } from "@/lib/gateway/ActionCaller";
import { StalePages } from "@/lib/routes/StalePages";
import { invalidateCachedPages } from "@/lib/swCache";
import { markNotificationsRead } from "@/modules/notifications/actions/notificationController";

/**
 * Marks all notifications read on an actual visit to /notifications, not
 * during RSC prefetch (which would fire before the user really saw the list).
 */
export function MarkReadOnView() {
  const router = useRouter();

  useEffect(() => {
    ActionCaller.run(markNotificationsRead).then((result) => {
      if (result.error) return;
      invalidateCachedPages(StalePages.afterNotificationsRead());
      router.refresh();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}
