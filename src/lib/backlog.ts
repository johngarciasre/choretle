/**
 * D6: older open work is shown in a collapsed Backlog area, never mixed into
 * today's work and never in the same pile as expired work.
 *
 * The split happens on the **server** because "older than today" is the
 * *household's* today, and a browser does not know the household's timezone.
 *
 * The comparison is a day-key comparison, not an instant arithmetic: a job's
 * due date is stored as the UTC midnight of the day the picker showed
 * (`generateForSlateDay` stamps `startOfLocalDay(day, "UTC")`; a one-off stores
 * `new Date("2026-12-05")`), so its UTC day key **is** its due day. Comparing
 * `due_date < startOfLocalDay(today, householdTz)` — the literal reading of §10 —
 * would put every one of today's generated jobs into the backlog each morning in
 * any zone west of UTC, which is the same day-key class of bug P2 removed from
 * the scheduling paths. So: the job's day key vs the household's today key.
 *
 * `lost` is never backlogged — it is closed, not late.
 */

import { localDateOf } from "./schedule";

export interface BacklogCounts {
  todo: number;
  doing: number;
  under_review: number;
  /** Everything past-due and still open: the three above, added up. */
  total: number;
}

export interface BacklogBlock<T> {
  jobs: T[];
  counts: BacklogCounts;
}

export interface BacklogJobLike {
  status: string;
  due_date?: string | Date | null;
}

/** The statuses a backlog row can have: work a person can still act on. */
const ACTIONABLE = ["todo", "doing"] as const;

/** The statuses that count towards the header, which is one wider (§10). */
const COUNTED = ["todo", "doing", "under_review"] as const;

/** A job's due day as a `YYYY-MM-DD` key in UTC. `null` when undated. */
export function dueDayKey(due: string | Date | null | undefined): string | null {
  if (!due) return null;
  const instant = due instanceof Date ? due : new Date(due);
  if (Number.isNaN(instant.getTime())) return null;
  return localDateOf(instant, "UTC");
}

/** Past due: the job's day is strictly before the household's today. */
function isPastDue(job: BacklogJobLike, localDate: string): boolean {
  const day = dueDayKey(job.due_date);
  return day !== null && day < localDate;
}

/**
 * Does this job belong in the collapsed backlog?
 *
 * `todo`/`doing` and past due. Submitted work (`under_review`) deliberately does
 * not: it is waiting on a leader, not on the person who handed it in, so it stays
 * on the board where it can be seen. It is still *counted* in the header — that
 * is what `counts.under_review` is for.
 */
export function isBacklogged(job: BacklogJobLike, localDate: string): boolean {
  if (!(ACTIONABLE as readonly string[]).includes(job.status)) return false;
  return isPastDue(job, localDate);
}

/**
 * The colour-only header (§10): no status words, zeros omitted by the UI.
 *
 * `total` is the sum of the three, so the dots always add up to the number beside
 * them even though only the `todo`/`doing` rows are listed underneath.
 */
export function backlogCounts(jobs: BacklogJobLike[], localDate: string): BacklogCounts {
  const counts: BacklogCounts = { todo: 0, doing: 0, under_review: 0, total: 0 };
  for (const job of jobs) {
    if (!(COUNTED as readonly string[]).includes(job.status)) continue;
    if (!isPastDue(job, localDate)) continue;
    counts[job.status as "todo" | "doing" | "under_review"] += 1;
    counts.total += 1;
  }
  return counts;
}

/**
 * One rule, every surface: the rows that are today's work, and the rows that are
 * not. `jobs` keeps everything that is not a backlogged `todo`/`doing` row —
 * `done` is history and `under_review` is a decision someone owes.
 */
export function splitBacklog<T extends BacklogJobLike>(
  jobs: T[],
  localDate: string,
): { jobs: T[]; backlog: BacklogBlock<T> } {
  const today: T[] = [];
  const older: T[] = [];
  for (const job of jobs) {
    if (isBacklogged(job, localDate)) older.push(job);
    else today.push(job);
  }
  return { jobs: today, backlog: { jobs: older, counts: backlogCounts(jobs, localDate) } };
}
