"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { BrowserPushUnsubscriber } from "@/modules/identity/client/BrowserPushUnsubscriber";
import { SignOutService } from "@/modules/identity/client/SignOutService";
import { showToast } from "@/components/ui/toast-pill";

const signOutService = new SignOutService(new BrowserPushUnsubscriber(), () =>
  fetch("/api/auth/logout", { method: "POST" })
);

/** Sign-out for every button that offers it: stays put with a message when the server couldn't be reached. */
export function useSignOut(): { signOut: () => Promise<void>; signingOut: boolean } {
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);

  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    const signedOut = await signOutService.signOut();
    setSigningOut(false);
    if (!signedOut) {
      showToast("Couldn't sign you out. Check your connection and try again.");
      return;
    }
    router.push("/login");
    router.refresh();
  };

  return { signOut, signingOut };
}
