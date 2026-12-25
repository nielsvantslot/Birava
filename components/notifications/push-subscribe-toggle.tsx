"use client";

import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { subscribeToPush, unsubscribeFromPush } from "@/modules/notifications/actions/notificationController";
import { ActionCaller } from "@/lib/gateway/ActionCaller";
import { showToast } from "@/components/ui/toast-pill";
import { Switch } from "@/components/ui/switch";
import { PublicEnv } from "@/lib/env/PublicEnv";

type Status = "checking" | "unsupported" | "denied" | "off" | "on";

const SUBSCRIBE_TIMEOUT_MS = 10_000;

// Uint8Array.from() always allocates a real ArrayBuffer (never shared), so
// this pins that down explicitly rather than widening to the generic
// Uint8Array<ArrayBufferLike> a bare `Uint8Array` return type now defaults
// to — PushSubscriptionOptionsInit's BufferSource wants the former.
function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const base64Safe = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64Safe);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function PushSubscribeToggle({ onStatusChange }: { onStatusChange?: (enabled: boolean) => void }) {
  const [status, setStatus] = useState<Status>("checking");
  const [busy, setBusy] = useState(false);
  const [timedOut, setTimedOut] = useState(false);

  // Single place that reports "is push actually on" upward, rather than
  // threading it through every setStatus call site above.
  useEffect(() => {
    onStatusChange?.(status === "on");
  }, [status, onStatusChange]);

  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      setStatus("unsupported");
      return;
    }
    if (typeof Notification !== "undefined" && Notification.permission === "denied") {
      setStatus("denied");
      return;
    }
    navigator.serviceWorker
      .getRegistration()
      .then((registration) => registration?.pushManager.getSubscription())
      .then((subscription) => setStatus(subscription ? "on" : "off"))
      .catch(() => setStatus("off"));
  }, []);

  const handleEnable = async () => {
    setBusy(true);
    setTimedOut(false);
    let settled = false;

    // The browser call can resolve well after we've given up waiting on it
    // below (observed in the wild: a stuck OS-level notification permission
    // makes subscribe() hang, then silently succeed once it's fixed, seconds
    // after our timeout already fired). Complete registration whenever it
    // actually resolves, not just on the fast path, so it's never dangling.
    const completeSuccess = async (subscription: PushSubscription) => {
      if (settled) return;
      settled = true;
      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        showToast("Couldn't enable push notifications.");
        return;
      }
      const { endpoint } = json;
      const { p256dh, auth } = json.keys;
      const result = await ActionCaller.run(() => subscribeToPush({ endpoint, keys: { p256dh, auth } }));
      if (result.error) {
        // The server doesn't know this subscription, so nothing would ever
        // arrive on it. Drop it, or the next visit would show push as on.
        await subscription.unsubscribe().catch(() => {});
        showToast("Couldn't enable push notifications.");
        return;
      }
      setStatus("on");
      setTimedOut(false);
    };

    const vapidPublicKey = PublicEnv.vapidPublicKey;
    if (!vapidPublicKey) {
      showToast("Push notifications aren't configured.");
      setBusy(false);
      return;
    }

    try {
      // iOS Safari only honors Notification.requestPermission() while the call
      // is still inside the click's synchronous user-activation window — any
      // await before it (even a fast one) silently drops the permission prompt,
      // and every subscribe() call after that hangs until our timeout fires.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setStatus("denied");
        return;
      }
      // getRegistration() can resolve to undefined if the service worker hasn't
      // finished installing yet — e.g. right after a fresh "Add to Home Screen"
      // launch on iOS, where this races the app's own register() call. `ready`
      // waits for an active worker instead of snapshotting mid-install.
      const registration = await withTimeout(navigator.serviceWorker.ready, SUBSCRIBE_TIMEOUT_MS);
      const subscribePromise = registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });
      subscribePromise.then(completeSuccess).catch(() => {});

      const subscription = await withTimeout(subscribePromise, SUBSCRIBE_TIMEOUT_MS);
      await completeSuccess(subscription);
    } catch (e) {
      if (e instanceof Error && e.message === "timeout") {
        setTimedOut(true);
      } else if (!settled) {
        showToast("Couldn't enable push notifications.");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    setBusy(true);
    setTimedOut(false);
    let settled = false;

    const completeSuccess = () => {
      if (settled) return;
      settled = true;
      setStatus("off");
      setTimedOut(false);
    };

    try {
      const registration = await withTimeout(navigator.serviceWorker.ready, SUBSCRIBE_TIMEOUT_MS);
      const subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        completeSuccess();
        return;
      }
      const result = await ActionCaller.run(() => unsubscribeFromPush({ endpoint: subscription.endpoint }));
      if (result.error) {
        showToast("Couldn't disable push notifications.");
        return;
      }
      const unsubscribePromise = subscription.unsubscribe();
      unsubscribePromise.then(completeSuccess).catch(() => {});

      await withTimeout(unsubscribePromise, SUBSCRIBE_TIMEOUT_MS);
      completeSuccess();
    } catch (e) {
      if (e instanceof Error && e.message === "timeout") {
        setTimedOut(true);
      } else if (!settled) {
        showToast("Couldn't disable push notifications.");
      }
    } finally {
      setBusy(false);
    }
  };

  if (status === "checking") return null;

  const description =
    status === "on"
      ? "You'll get notified on this device."
      : "Get notified the moment someone cheers, follows, or logs a session.";

  return (
    <div id="push-notifications">
      <div className="switch-row">
        <div className="rowmark">
          <svg viewBox="0 0 24 24">
            <path d="M18 8a6 6 0 00-12 0c0 7-3 9-3 9h18s-3-2-3-9"></path>
            <path d="M13.7 21a2 2 0 01-3.4 0"></path>
          </svg>
        </div>
        <div className="grow">
          <b>Allow on this device</b>
          <p>
            {status === "unsupported"
              ? "Not available in this browser. Install Birava to your home screen to enable push."
              : status === "denied"
                ? "Blocked in your browser. Enable notifications for this site, then reload the page."
                : description}
          </p>
        </div>
        {status !== "unsupported" && status !== "denied" && (
          <Switch
            on={status === "on"}
            onClick={status === "on" ? handleDisable : handleEnable}
            disabled={busy}
            label="Push notifications"
          />
        )}
      </div>
      {timedOut && (
        <div className="callout warn" style={{ marginTop: 14 }}>
          <div className="mark">
            <AlertTriangle size={20} strokeWidth={1.8} />
          </div>
          <div>
            <b>This is taking longer than expected</b>
            <p>
              Check that notifications are allowed for this app in your phone&apos;s system settings
              (on Android: Settings → Apps → Chrome/Birava → Notifications), then try again.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
