"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { statusStyle } from "@/lib/statusColor";
import { takeoverBoardMarker } from "@/lib/reviewCopy";
import { formatPoints, isNoPoints, shouldShowPointsBadge } from "@/lib/points/display";
import type { BacklogCounts } from "@/lib/backlog";

/**
 * D6/§10: older open work, collapsed by default, expanded on tap.
 *
 * The header carries **colour and a number, never a status word** (D12): green
 * `todo`, orange `doing`, sand `under_review`, zeros omitted. `lost` is not
 * counted — expired work is closed, not late.
 *
 * The counts come from the server (`src/lib/backlog.ts`), because the split needs
 * the household's timezone and a browser does not know it.
 */
export interface BacklogJob {
  id: string;
  name: string;
  points?: number | null;
  status: string;
  /** The kanban and dashboard send snake_case; the profile route camelCase. */
  due_date?: string | null;
  dueDate?: string | null;
  slate_name?: string | null;
  taskName?: string | null;
  /** Requester's name when a takeover is pending; omitted by non-kanban routes. */
  pendingTakeoverBy?: string | null;
}

export type { BacklogCounts };

/** The concrete block the API sends and the sections render. */
export interface BacklogBlockShape {
  jobs: BacklogJob[];
  counts: BacklogCounts;
}

/**
 * Expanded or collapsed survives navigation but not a new browser session
 * ("state kept per session", §10).
 */
const STORAGE_KEY = "choretle:backlog-expanded";

/**
 * A due date is stored as the UTC midnight of the day that was picked, so read it
 * back in UTC. Formatted in the browser's local zone it would show the day before
 * for anyone west of UTC — the same day-key mistake the server avoids.
 */
function formatDueDay(job: BacklogJob): string | null {
  const raw = job.due_date ?? job.dueDate;
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

function CountPill({ status, count }: { status: "todo" | "doing" | "under_review"; count: number }) {
  const style = statusStyle(status);
  return (
    <span
      className="flex items-center gap-1 text-sm font-bold text-ink/70"
      // Colour carries the meaning; the label is for screen readers and tooltips.
      aria-label={`${count} ${style.label.toLowerCase()}`}
    >
      <span className={cn("h-2.5 w-2.5 rounded-full", style.dot)} aria-hidden />
      {count}
    </span>
  );
}

/** One quiet row: colour dot, name, due day, points. */
function BacklogRow({ job, showPoints }: { job: BacklogJob; showPoints: boolean }) {
  const style = statusStyle(job.status);
  const due = formatDueDay(job);
  return (
    <Link
      href={`/jobs/${job.id}`}
      className="flex items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-ink/5"
    >
      <span className={cn("h-2 w-2 rounded-full shrink-0", style.dot)} aria-hidden />
      <span className="flex-1 truncate text-sm font-bold text-ink/70">{job.name}</span>
      {job.pendingTakeoverBy && (
        <span className="shrink-0 text-xs text-ink/40">
          {takeoverBoardMarker(job.pendingTakeoverBy)}
        </span>
      )}
      {due && <span className="shrink-0 text-xs text-ink/40">due {due}</span>}
      {showPoints && isNoPoints(job.points) ? (
        <span className="shrink-0 text-xs font-bold text-ink/40">{formatPoints(job.points)}</span>
      ) : showPoints && shouldShowPointsBadge(job.points) ? (
        <span className="flex shrink-0 items-center gap-1 text-xs font-bold text-ink/50">
          <Star size={10} fill="currentColor" /> {job.points}
        </span>
      ) : null}
    </Link>
  );
}

/** The other half of a split payload: work that is not backlogged. */
export function JobRows({ jobs, showPoints = true }: { jobs: BacklogJob[]; showPoints?: boolean }) {
  return (
    <div className="space-y-1">
      {jobs.map((job) => (
        <BacklogRow key={job.id} job={job} showPoints={showPoints} />
      ))}
    </div>
  );
}

export function BacklogSection({
  backlog,
  className,
  showPoints = true,
}: {
  backlog?: BacklogBlockShape | null;
  className?: string;
  showPoints?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(STORAGE_KEY) === "1") setExpanded(true);
    } catch {
      // Private browsing, or no storage: stay collapsed.
    }
  }, []);

  const toggle = useCallback(() => {
    setExpanded((current) => {
      const next = !current;
      try {
        sessionStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Same.
      }
      return next;
    });
  }, []);

  const counts = backlog?.counts;
  const jobs = backlog?.jobs ?? [];
  if (!counts || counts.total === 0) return null;

  return (
    <section className={cn("rounded-2xl bg-white/70 ring-1 ring-ink/5", className)}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        <span className="font-display font-bold text-ink">Backlog</span>
        <span className="ml-auto flex items-center gap-3">
          {counts.todo > 0 && <CountPill status="todo" count={counts.todo} />}
          {counts.doing > 0 && <CountPill status="doing" count={counts.doing} />}
          {counts.under_review > 0 && <CountPill status="under_review" count={counts.under_review} />}
          <span className="text-sm font-bold text-ink/40">{counts.total}</span>
        </span>
        <ChevronDown
          size={16}
          className={cn("shrink-0 text-ink/40 transition-transform", expanded && "rotate-180")}
          aria-hidden
        />
      </button>

      {expanded && (
        <div className="px-2 pb-3">
          {jobs.length > 0 ? (
            <JobRows jobs={jobs} showPoints={showPoints} />
          ) : (
            <p className="px-3 py-2 text-xs text-ink/50">
              Nothing old is left to finish — the rest is waiting on a review.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export default BacklogSection;
