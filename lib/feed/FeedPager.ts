export type FeedCursor = { endedAt: string; id: string };

export type FeedPage<TSession, TCheer> = {
  sessions: TSession[];
  cheers: [string, TCheer][];
  commentCounts: [string, number][];
  nextCursor: FeedCursor | null;
};

type Ordered = { id: string; end: string };

/** Combines the feed's server-rendered first page with the pages loaded by scrolling. Newest-ended first, ties by id, as the query orders them. */
export class FeedPager {
  /** Adds the page fetched for `cursor`. A page for a cursor that is no longer current is dropped. */
  static append<S extends Ordered, C>(current: FeedPage<S, C>, cursor: FeedCursor, page: FeedPage<S, C>): FeedPage<S, C> {
    const expected = current.nextCursor;
    if (!expected || expected.id !== cursor.id || expected.endedAt !== cursor.endedAt) return current;
    const known = new Set(current.sessions.map((s) => s.id));
    return {
      sessions: [...current.sessions, ...page.sessions.filter((s) => !known.has(s.id))],
      cheers: [...current.cheers, ...page.cheers],
      commentCounts: [...current.commentCounts, ...page.commentCounts],
      nextCursor: page.nextCursor,
    };
  }

  /** Replaces the top of the feed with a freshly rendered first page, keeping older sessions already scrolled into view. */
  static refresh<S extends Ordered, C>(current: FeedPage<S, C>, first: FeedPage<S, C>): FeedPage<S, C> {
    const boundary = first.nextCursor;
    const newestKnown = current.sessions[0];
    if (!boundary || !newestKnown) return first;
    // Everything loaded is older than the new page: there may be sessions in between that were never fetched.
    if (FeedPager.isOlder(newestKnown, boundary)) return first;

    const fresh = new Set(first.sessions.map((s) => s.id));
    const older = current.sessions.filter((s) => !fresh.has(s.id) && FeedPager.isOlder(s, boundary));
    if (older.length === 0) return first;
    return {
      sessions: [...first.sessions, ...older],
      // Later entries win when these become a Map, so the fresh counts go last.
      cheers: [...current.cheers, ...first.cheers],
      commentCounts: [...current.commentCounts, ...first.commentCounts],
      nextCursor: current.nextCursor,
    };
  }

  private static isOlder(session: Ordered, cursor: FeedCursor): boolean {
    return session.end < cursor.endedAt || (session.end === cursor.endedAt && session.id < cursor.id);
  }
}
