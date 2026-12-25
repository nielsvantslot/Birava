"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createComment, deleteComment } from "@/modules/social/actions/socialController";
import { ActionCaller } from "@/lib/gateway/ActionCaller";
import { ProfileRoute } from "@/lib/routes/ProfileRoute";
import { StalePages } from "@/lib/routes/StalePages";
import { invalidateCachedPages } from "@/lib/swCache";
import { showToast } from "@/components/ui/toast-pill";
import { Avatar } from "@/components/ui/avatar";
import { UsernameLabel } from "@/components/ui/username-label";
import { timeAgo } from "@/lib/dates";
import type { CommentDTO } from "@/lib/dtos";

/** The session detail page's comment thread: list + composer. */
export function CommentsSection({
  sessionId,
  tz,
  currentUserId,
  initial,
}: {
  sessionId: string;
  tz: string;
  currentUserId: string;
  initial: CommentDTO[];
}) {
  const router = useRouter();
  const [comments, setComments] = useState(initial);
  const [body, setBody] = useState("");
  const [isPending, startTransition] = useTransition();
  const sectionRef = useRef<HTMLDivElement>(null);

  // Next's client-side <Link> navigation doesn't reliably scroll to a
  // hash on a route change (only a hard navigation does it natively) —
  // scroll explicitly once this section has mounted.
  useEffect(() => {
    if (window.location.hash !== "#comments") return;
    const id = requestAnimationFrame(() => {
      sectionRef.current?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(id);
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = body.trim();
    if (!trimmed) return;

    startTransition(async () => {
      const result = await ActionCaller.run(() => createComment({ sessionId, body: trimmed }));
      if (result.error || !result.comment) {
        showToast(result.error ?? "Failed to comment");
        return;
      }
      setComments((c) => [...c, result.comment!]);
      setBody("");
      // SocialActs's "N comments" pill (components/drink/social-row.tsx) is
      // a server-fetched count from a sibling Suspense boundary, not local
      // state here — without this it goes stale for the rest of the visit.
      invalidateCachedPages(StalePages.afterSessionInteraction(sessionId));
      router.refresh();
    });
  };

  const handleDelete = (commentId: string) => {
    const prev = comments;
    setComments((c) => c.filter((x) => x.id !== commentId));
    startTransition(async () => {
      const result = await ActionCaller.run(() => deleteComment({ commentId }));
      if (result.error) {
        setComments(prev);
        showToast(result.error);
        return;
      }
      invalidateCachedPages(StalePages.afterSessionInteraction(sessionId));
      router.refresh();
    });
  };

  return (
    <div id="comments" className="comments" ref={sectionRef}>
      <div className="h-row" style={{ padding: "12px 16px 2px", marginBottom: 0 }}>
        <h3>Comments</h3>
        <span
          style={{
            fontSize: 13,
            color: "var(--ink-dim)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {comments.length}
        </span>
      </div>

      {comments.length > 0 && (
        <div className="comment-list">
          {comments.map((c) => (
            <div className="comment-row" key={c.id}>
              {/* prefetch={false} on both: staleTimes.dynamic is 0
                  (next.config.ts), so prefetching every commenter's profile
                  on render is pure waste. */}
              <Link className="avatar" href={ProfileRoute.page(c.username)} prefetch={false}>
                <Avatar userId={c.userId} username={c.username} avatarUrl={c.avatarUrl} />
              </Link>
              <div className="grow">
                <div className="comment-meta">
                  <Link href={ProfileRoute.page(c.username)} prefetch={false}>
                    <UsernameLabel name={<b>{c.username}</b>} isDeveloper={c.isDeveloper} />
                  </Link>
                  <span>{timeAgo(new Date(c.createdAt), tz)}</span>
                </div>
                <p className="comment-body">{c.body}</p>
              </div>
              {c.userId === currentUserId && (
                <button
                  className="comment-delete"
                  onClick={() => handleDelete(c.id)}
                  aria-label="Delete comment"
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <form className="comment-form" onSubmit={handleSubmit}>
        <input
          type="text"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Add a comment"
          maxLength={500}
          aria-label="Add a comment"
        />
        <button type="submit" disabled={isPending || !body.trim()}>
          Post
        </button>
      </form>
    </div>
  );
}
