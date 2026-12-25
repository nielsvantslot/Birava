"use client";

import { useSignOut } from "@/components/layout/use-sign-out";

export function SignOutButton() {
  const { signOut, signingOut } = useSignOut();

  return (
    <button className="btn btn-ghost" onClick={signOut} disabled={signingOut}>
      {signingOut ? "Signing out…" : "Sign out"}
    </button>
  );
}
