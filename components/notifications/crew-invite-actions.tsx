"use client";

import { useState, useTransition } from "react";
import { respondToCrewInvite } from "@/modules/crews/actions/groupController";
import { ActionCaller } from "@/lib/gateway/ActionCaller";
import { showToast } from "@/components/ui/toast-pill";
import { invalidateCachedPages } from "@/lib/swCache";

type Status = "PENDING" | "ACCEPTED" | "DECLINED";

export function CrewInviteActions({ inviteId, initialStatus }: { inviteId: string; initialStatus: Status }) {
  const [status, setStatus] = useState<Status>(initialStatus);
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [, startTransition] = useTransition();

  const respond = (accept: boolean) => {
    setBusy(accept ? "accept" : "decline");
    startTransition(async () => {
      const result = await ActionCaller.run(() => respondToCrewInvite({ inviteId, accept }));
      if (result.error) {
        showToast(result.error);
      } else {
        setStatus(accept ? "ACCEPTED" : "DECLINED");
        invalidateCachedPages(result.revalidatedPaths ?? []);
      }
      setBusy(null);
    });
  };

  if (status === "ACCEPTED") return <span className="code">Joined</span>;
  if (status === "DECLINED") return <span className="code">Declined</span>;

  return (
    <div style={{ display: "flex", gap: 8 }}>
      <button className="btn btn-ghost" disabled={busy !== null} onClick={() => respond(false)}>
        {busy === "decline" ? "…" : "Decline"}
      </button>
      <button className="btn btn-primary" disabled={busy !== null} onClick={() => respond(true)}>
        {busy === "accept" ? "…" : "Accept"}
      </button>
    </div>
  );
}
