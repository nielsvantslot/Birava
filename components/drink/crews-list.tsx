import Link from "next/link";
import { OrdinalFormatter } from "@/lib/format/ordinalFormatter";
import { PluralFormatter } from "@/lib/format/pluralFormatter";
import { EmptyState } from "@/components/ui/empty-state";
import type { CrewSummary } from "@/modules/crews/server/groupQueries";

interface CrewsListProps {
  crews: CrewSummary[];
}

/** The current user's crew memberships — same row shape as user-list.tsx. */
export function CrewsList({ crews }: CrewsListProps) {
  if (crews.length === 0) {
    return <EmptyState>No crews yet — start one below or join with a code.</EmptyState>;
  }

  return (
    <>
      {crews.map((crew) => (
        // prefetch={false}: staleTimes.dynamic is 0 (next.config.ts), so
        // prefetching every crew's detail page on render is pure waste.
        <Link
          key={crew.id}
          href={`/crews/${crew.id}`}
          className="row"
          style={{ textDecoration: "none", color: "inherit" }}
          prefetch={false}
        >
          <div className="avatar">{crew.name.slice(0, 2).toUpperCase()}</div>
          <div className="grow">
            <b>{crew.name}</b>
            <span>
              {crew.memberCount} member{PluralFormatter.suffix(crew.memberCount)}
              {crew.closed ? " · Closed" : ""}
              {crew.rank ? ` · you're ${OrdinalFormatter.format(crew.rank)} since you joined` : ""}
            </span>
          </div>
          {/* A closed crew stops accepting new members (joinGroup blocks it),
              so showing the code that no longer works is misleading. No code means the viewer may not share it. */}
          {crew.inviteCode && !crew.closed && <span className="code">{crew.inviteCode}</span>}
        </Link>
      ))}
    </>
  );
}
