"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { sendCrewInvite } from "@/modules/crews/actions/groupController";
import { ActionCaller } from "@/lib/gateway/ActionCaller";
import { ApiClient } from "@/lib/gateway/ApiClient";
import { showToast } from "@/components/ui/toast-pill";
import { Avatar } from "@/components/ui/avatar";
import { UsernameLabel } from "@/components/ui/username-label";
import { EmptyState } from "@/components/ui/empty-state";

const SEARCH_DEBOUNCE_MS = 300;

type Candidate = { userId: string; username: string; avatarUrl: string | null; isDeveloper: boolean };
type CandidatesResult = { candidates: Candidate[]; total: number; pending: Candidate[] };

function CandidateRow({
  candidate,
  action,
}: {
  candidate: Candidate;
  action: React.ReactNode;
}) {
  return (
    <div className="row" key={candidate.userId}>
      <div className="avatar">
        <Avatar userId={candidate.userId} username={candidate.username} avatarUrl={candidate.avatarUrl} />
      </div>
      <UsernameLabel
        as="div"
        className="grow"
        block
        name={<b>{candidate.username}</b>}
        isDeveloper={candidate.isDeveloper}
      />
      {action}
    </div>
  );
}

/**
 * Dedicated invite screen (/crews/[id]/invite) rather than an inline panel —
 * a mutual-follow list can run into the hundreds, so it needs its own
 * search + pagination instead of dumping everyone into one page load.
 */
export function CrewInvitePage({
  crewId,
  initial,
}: {
  crewId: string;
  initial: CandidatesResult;
}) {
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>(initial.candidates);
  const [total, setTotal] = useState(initial.total);
  const [pending] = useState<Candidate[]>(initial.pending);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sentTo, setSentTo] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped by every keystroke, so a response for an older search (or an older
  // search's next page) can't overwrite a newer one's results.
  const requestIdRef = useRef(0);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const fetchCandidates = (params: { search?: string; offset?: number }) =>
    ApiClient.get<CandidatesResult>(`/api/crews/${crewId}/invite-candidates`, params).catch(() => null);

  const runSearch = (value: string) => {
    setQuery(value);
    setLoading(true);
    const requestId = ++requestIdRef.current;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      startTransition(async () => {
        const result = await fetchCandidates({ search: value.trim() || undefined });
        if (requestIdRef.current !== requestId) return;
        setLoading(false);
        if (!result) {
          showToast("Couldn't search. Check your connection and try again.");
          return;
        }
        setCandidates(result.candidates);
        setTotal(result.total);
      });
    }, SEARCH_DEBOUNCE_MS);
  };

  const loadMore = () => {
    setLoadingMore(true);
    const requestId = requestIdRef.current;
    startTransition(async () => {
      const result = await fetchCandidates({ search: query.trim() || undefined, offset: candidates.length });
      setLoadingMore(false);
      if (requestIdRef.current !== requestId) return;
      if (!result) {
        showToast("Couldn't load more. Check your connection and try again.");
        return;
      }
      setCandidates((c) => [...c, ...result.candidates]);
    });
  };

  const handleInvite = (candidate: Candidate) => {
    setBusyId(candidate.userId);
    startTransition(async () => {
      const result = await ActionCaller.run(() => sendCrewInvite({ groupId: crewId, invitedUserId: candidate.userId }));
      if (result.error) {
        showToast(result.error);
      } else {
        showToast(`Invited ${candidate.username}`);
        setSentTo((s) => new Set(s).add(candidate.userId));
      }
      setBusyId(null);
    });
  };

  return (
    <>
      <div className="section">
        <div className="field" style={{ marginBottom: 4 }}>
          <label htmlFor="crew-invite-search">Search</label>
          <input
            id="crew-invite-search"
            type="text"
            placeholder="Search mutual follows…"
            value={query}
            onChange={(e) => runSearch(e.target.value)}
            autoFocus
          />
        </div>
        <p style={{ fontSize: 12.5, color: "var(--ink-dim)" }}>
          Only people you mutually follow show up here.
        </p>
      </div>

      <div className="section">
        {loading && (
          <p style={{ fontSize: 14, color: "var(--ink-dim)", padding: "14px 0" }}>Loading…</p>
        )}

        {!loading && candidates.length === 0 && (
          <EmptyState>
            {query.trim()
              ? "No mutual follows match that search."
              : "No one to invite yet — you need to mutually follow someone first."}
          </EmptyState>
        )}

        {!loading &&
          candidates.map((c) => (
            <CandidateRow
              key={c.userId}
              candidate={c}
              action={
                <button
                  className="btn btn-ghost"
                  disabled={busyId === c.userId || sentTo.has(c.userId)}
                  onClick={() => handleInvite(c)}
                >
                  {sentTo.has(c.userId) ? "Invited" : busyId === c.userId ? "Inviting…" : "Invite"}
                </button>
              }
            />
          ))}

        {!loading && candidates.length < total && (
          <button
            className="btn btn-ghost"
            style={{ marginTop: 12 }}
            onClick={loadMore}
            disabled={loadingMore}
          >
            {loadingMore ? "Loading…" : `Load more (${total - candidates.length} left)`}
          </button>
        )}
      </div>

      {pending.length > 0 && (
        <div className="section">
          <div className="h-row" style={{ marginBottom: 6 }}>
            <h3>Pending</h3>
          </div>
          {pending.map((c) => (
            <CandidateRow key={c.userId} candidate={c} action={<span className="code">Invited</span>} />
          ))}
        </div>
      )}
    </>
  );
}
