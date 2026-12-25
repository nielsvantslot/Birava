import { unsubscribeFromPush } from "@/modules/notifications/actions/notificationController";
import type { IPushUnsubscriber } from "./IPushUnsubscriber";

/** Removes this browser's push subscription, both on the server and in the browser. */
export class BrowserPushUnsubscriber implements IPushUnsubscriber {
  async unsubscribe(): Promise<void> {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    // Not `ready`: that never resolves when no service worker is installed.
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) return;
    // Either one alone already stops the pushes, so one failing must not skip the other.
    await Promise.allSettled([unsubscribeFromPush({ endpoint: subscription.endpoint }), subscription.unsubscribe()]);
  }
}
