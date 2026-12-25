import { describe, expect, it } from "vitest";
import { FeedPager, type FeedPage } from "./FeedPager";

type Item = { id: string; end: string; title?: string };

const at = (hour: number) => new Date(Date.UTC(2026, 5, 1, hour)).toISOString();
const item = (hour: number, title?: string): Item => ({ id: `s${String(hour).padStart(2, "0")}`, end: at(hour), title });
const page = (hours: number[], hasMore: boolean): FeedPage<Item, number> => {
  const sessions = hours.map((h) => item(h));
  const last = sessions[sessions.length - 1];
  return {
    sessions,
    cheers: sessions.map((s) => [s.id, 0]),
    commentCounts: sessions.map((s) => [s.id, 0]),
    nextCursor: hasMore && last ? { endedAt: last.end, id: last.id } : null,
  };
};
const ids = (p: FeedPage<Item, number>) => p.sessions.map((s) => s.id);

describe("FeedPager.append", () => {
  it("adds the next page and moves the cursor", () => {
    const first = page([10, 9], true);
    const all = FeedPager.append(first, first.nextCursor!, page([8, 7], false));
    expect(ids(all)).toEqual(["s10", "s09", "s08", "s07"]);
    expect(all.nextCursor).toBeNull();
  });

  it("ignores a page fetched for a cursor that a refresh has since replaced", () => {
    const first = page([10, 9], true);
    const refreshed = page([12, 11], true);
    expect(FeedPager.append(refreshed, first.nextCursor!, page([8, 7], false))).toBe(refreshed);
  });
});

describe("FeedPager.refresh", () => {
  it("shows a new session on top without losing the one it pushed off the first page", () => {
    const first = page([10, 9], true);
    const loaded = FeedPager.append(first, first.nextCursor!, page([8, 7], true));
    const result = FeedPager.refresh(loaded, page([11, 10], true));
    expect(ids(result)).toEqual(["s11", "s10", "s09", "s08", "s07"]);
    expect(result.nextCursor).toEqual({ endedAt: at(7), id: "s07" });
  });

  it("takes the fresh version of a session and its counts", () => {
    const fresh = page([10], false);
    fresh.sessions = [item(10, "Renamed")];
    fresh.cheers = [["s10", 3]];
    const result = FeedPager.refresh(page([10], false), fresh);
    expect(result.sessions[0]!.title).toBe("Renamed");
    expect(new Map(result.cheers).get("s10")).toBe(3);
  });

  it("drops a deleted session", () => {
    expect(ids(FeedPager.refresh(page([10, 9, 8], false), page([10, 8], false)))).toEqual(["s10", "s08"]);
  });

  it("starts over when there may be unseen sessions between the new first page and what was loaded", () => {
    const fresh = page([20, 19], true);
    expect(FeedPager.refresh(page([10, 9], true), fresh)).toEqual(fresh);
  });

  it("uses the fresh cursor when nothing older was loaded", () => {
    const fresh = page([10, 9], true);
    expect(FeedPager.refresh(page([10, 9], true), fresh)).toEqual(fresh);
  });
});
