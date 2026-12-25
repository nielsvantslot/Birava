"use client";

import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { SessionCard } from "@/components/drink/session-card";
import { FeedPager, type FeedCursor, type FeedPage } from "@/lib/feed/FeedPager";
import { ApiClient } from "@/lib/gateway/ApiClient";
import type { FeedSessionsPage } from "@/modules/checkins/server/drinkReads";
import type { DrinkSession } from "@/modules/sessions/domain/sessions";
import type { CheerState } from "@/modules/social/server/cheerQueries";

/**
 * The dashboard feed, with Instagram-style infinite scroll: the initial page
 * is server-rendered (page.tsx), everything past it loads as the viewer
 * nears the bottom. Fetches GET /api/feed — the same function and page shape
 * the initial server render used, so there's exactly one way a page of feed
 * data gets assembled.
 *
 * The server-rendered first page stays the source of truth: when a refresh or
 * a server action renders it again, its new sessions and counts replace the
 * old ones, and pages already scrolled into view are kept (FeedPager).
 *
 * Keyed by the caller on `onlyOwn` (see page.tsx) so switching tabs remounts
 * this component fresh instead of needing an effect to reset paginated state
 * against new initial props.
 */
export function DashboardFeed({
  initialSessions,
  initialCheers,
  initialCommentCounts,
  initialNextCursor,
  tz,
  currentUserId,
  onlyOwn,
  legendVenue,
  newestOwnId,
}: {
  initialSessions: DrinkSession[];
  initialCheers: FeedSessionsPage["cheers"];
  initialCommentCounts: FeedSessionsPage["commentCounts"];
  initialNextCursor: FeedCursor | null;
  tz: string;
  currentUserId: string;
  onlyOwn: boolean;
  legendVenue: string | null;
  newestOwnId: string | undefined;
}) {
  const firstPage: FeedPage<DrinkSession, CheerState> = {
    sessions: initialSessions,
    cheers: initialCheers,
    commentCounts: initialCommentCounts,
    nextCursor: initialNextCursor,
  };
  const [feed, setFeed] = useState(firstPage);
  // A new array means the server rendered the page again.
  const [renderedSessions, setRenderedSessions] = useState(initialSessions);
  if (renderedSessions !== initialSessions) {
    setRenderedSessions(initialSessions);
    setFeed(FeedPager.refresh(feed, firstPage));
  }
  const { sessions, nextCursor: cursor } = feed;
  const cheers = useMemo(() => new Map(feed.cheers), [feed.cheers]);
  const commentCounts = useMemo(() => new Map(feed.commentCounts), [feed.commentCounts]);
  const [failed, setFailed] = useState(false);
  const [isPending, startTransition] = useTransition();
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!cursor || isPending || failed) return;
    const el = sentinelRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        observer.disconnect();
        startTransition(async () => {
          try {
            const page = await ApiClient.get<FeedSessionsPage>("/api/feed", {
              onlyOwn,
              beforeEndedAt: cursor.endedAt,
              beforeId: cursor.id,
            });
            setFeed((current) => FeedPager.append(current, cursor, page));
          } catch {
            // Offline/network blip — stop auto-retrying so we don't spam
            // failed requests; the button below takes over.
            setFailed(true);
          }
        });
      },
      // Start fetching well before the sentinel is actually on-screen, so
      // the next page is usually there by the time the viewer scrolls to it.
      { rootMargin: "800px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [cursor, isPending, failed, onlyOwn]);

  return (
    <>
      {sessions.map((session, index) => (
        <Fragment key={session.id}>
          <SessionCard
            session={session}
            tz={tz}
            isSelf={session.userId === currentUserId}
            legendVenue={session.id === newestOwnId ? legendVenue : null}
            cheer={cheers.get(session.id) ?? { count: 0, on: false }}
            commentCount={commentCounts.get(session.id) ?? 0}
            priority={index === 0}
          />
          {index === 0 && (
            <div className="hint">
              <span className="mark">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="9"></circle>
                  <path d="M12 16v-4M12 8h.01"></path>
                </svg>
              </span>
              <div>
                <b>Check-ins on the same night group into a session.</b> Log
                each drink as you go — Birava stitches your evening together.
              </div>
            </div>
          )}
        </Fragment>
      ))}
      {cursor && !failed && <div ref={sentinelRef} aria-hidden style={{ height: 1 }} />}
      {isPending && (
        <div style={{ textAlign: "center", padding: "20px 16px", fontSize: 13.5, color: "var(--ink-dim)" }}>
          Loading more…
        </div>
      )}
      {cursor && failed && (
        <div className="section" style={{ textAlign: "center" }}>
          <p style={{ fontSize: 13.5, color: "var(--ink-dim)", marginBottom: 12 }}>
            Couldn&apos;t load older sessions.
          </p>
          <button type="button" className="btn btn-ghost" onClick={() => setFailed(false)}>
            Try again
          </button>
        </div>
      )}
    </>
  );
}
