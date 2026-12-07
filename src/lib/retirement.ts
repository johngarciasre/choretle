/**
 * Retirement: what happens to work the calendar has moved past.
 *
 * Work that nobody finished has to stop pretending to be current, and it has to
 * do that on the slate's own clock rather than a fixed week:
 *
 *   repeating      a slate's earlier lists are retired the moment that slate
 *                  generates the next list — so a daily chore retires tomorrow
 *                  and a Tue/Fri chore retires on Friday (D4)
 *   one-off        three days past its due date (or creation), because it has no
 *                  interval to inherit (D5)
 *   submitted      `under_review` is auto-approved instead of lost: the helper
 *                  said it was done and nobody looked, so the helper keeps the
 *                  points (D11)
 *   slate gone     a deactivated or deleted slate retires its own open work,
 *                  because nothing will ever replace those lists
 *
 * Rules that hold everywhere in here:
 *   - `done` is history and points. Retirement never touches it.
 *   - `lost` work pays nothing and moves no streak, but it does write a
 *     `job_history` row, so "where did my chore go" is answerable.
 *   - Auto-approval goes through `completeJob()` — the only place a job pays
 *     out. Two copies of "award points once" is how someone gets paid twice.
 *
 * Callable, not called: P5's tick runs this per household work unit, after
 * generation. Nothing here reads a request, a session or a route.
 */
import { withTx } from "@/db";
import { currentRequestId } from "@/db/tenant";
import { addDaysToLocalDate, localDateOf, startOfLocalDay } from "@/lib/schedule";
import { completeJob } from "@/lib/jobCompletion";
import { resolveLostJob, type LossReason } from "@/lib/jobLoss";
import { publishNotification } from "@/lib/notifications/notify";

/** Why a job was retired. Recorded verbatim in `job_history.details`. */
export type RetirementReason = "superseded" | "slate_inactive" | "stale";

export interface RetirementResult {
  /** Jobs that moved to `lost` in this run. */
  lost: number;
  /** Jobs that moved to `done` because nobody reviewed them in time. */
  autoApproved: number;
}

/** The statuses retirement may act on. `done` is history, `lost` is already final. */
const OPEN_STATUSES = "'todo','doing','under_review'";

/**
 * D5: a one-off chore expires **3 days after** its due date (or creation), as
 * day keys — due day + 3 <= the household's local today. "Three days after a
 * Tuesday" is Friday, so a Tuesday chore is gone on Friday morning, not
 * Saturday (§13: "lost on day 4, not day 3").
 */
const ONE_OFF_GRACE_DAYS = 3;

/** Human-readable history detail for an auto-approval, naming its cause. */
export const AUTO_APPROVAL_DETAILS: Record<RetirementReason, string> = {
  superseded:
    "Auto-approved (superseded): the slate generated its next occurrence and nobody reviewed this chore in time",
  slate_inactive:
    "Auto-approved (slate_inactive): the slate was archived or deactivated and nobody reviewed this chore in time",
  stale:
    "Auto-approved (stale): a one-off chore went three days past its due date without review",
};

interface RetirableJob {
  id: string;
  status: string;
  reason: RetirementReason;
}

/**
 * Retire the household's stale work for one local day.
 *
 * @param localDate the household's day, `YYYY-MM-DD` (see `todayIn`). The
 *   one-off window is measured from the start of this day, in the household's
 *   timezone, so a run at 23:59 and a run at 00:01 cannot disagree about which
 *   day a chore expired on.
 */
/**
 * Mark one job `lost` and record why. Kept as a delegate so existing callers
 * (and tests) keep working; `resolveLostJob` owns the write.
 *
 * `status IN ('todo','doing')` in the WHERE is what keeps `done` (and a `lost`
 * decided by a concurrent caller) out of reach. Returns whether it happened.
 */
export async function retireJob(
  _db: any,
  jobId: string,
  reason: string,
  now: string = new Date().toISOString(),
): Promise<boolean> {
  // The exported path is called outside any transaction. Wrap the status write,
  // history and ledger awards so a failure cannot leave a half-applied loss.
  // Production callers inside their own transaction call `resolveLostJob`
  // directly; `withTx` cannot nest on PGlite.
  return withTx((tx) => resolveLostJob(tx, jobId, reason as LossReason, now));
}

export async function markLostJobs(
  householdId: string,
  localDate: string,
  requestId: string | null = currentRequestId(),
): Promise<RetirementResult> {
  // Lists are stamped with their day's UTC midnight, so "not later than today"
  // is a plain instant comparison against tomorrow's UTC midnight. Bounding the
  // successor lookup is defence in depth: a list for a future day (bad data, or
  // a caller that bypassed the generation guard) must never retire today's work.
  const nextDayStart = startOfLocalDay(addDaysToLocalDate(localDate, 1), "UTC").toISOString();

  const { retirable, lost } = await withTx(async (db) => {
    // Everything that belongs to a slate: superseded by a newer list, or owned
    // by a slate that is archived (`is_active = 0`) or gone entirely (the slate
    // DELETE removes the row and leaves its lists behind).
    const scheduled = (await db
      .prepare(
        `SELECT j.id, j.status, l.slate_id,
                CASE WHEN s.id IS NULL OR coalesce(s.is_active, 0) = 0
                     THEN 'slate_inactive' ELSE 'superseded' END AS reason
           FROM jobs j
           JOIN lists l ON l.id = j.list_id
           LEFT JOIN slates s ON s.id = l.slate_id
          WHERE l.household_id = ?
            AND l.period <> 'one-off'
            AND j.status IN (${OPEN_STATUSES})
            AND (
              s.id IS NULL
              OR coalesce(s.is_active, 0) = 0
              OR EXISTS (
                SELECT 1 FROM lists newer
                 WHERE newer.slate_id = l.slate_id
                   AND newer.start_date > l.start_date
                   AND newer.start_date < ?
              )
            )
            AND (
              j.status = 'under_review'
              OR NOT EXISTS (
                SELECT 1 FROM reviews r
                 WHERE r.job_id = j.id AND r.kind = 'takeover' AND r.status = 'pending'
              )
            )`,
      )
      .all(householdId, nextDayStart)) as any[];

    // One-off chores live in a single long-lived hidden list, so their expiry is
    // their own clock rather than a successor list.
    // Compared as day keys, not instants: a job's due date is stored as UTC
    // midnight of the day the picker showed, so its UTC day key *is* its due
    // day. Subtracting instants would put the window on a different day in any
    // zone east of UTC (Tokyo's local midnight is 15:00Z the day before).
    const oneOffCandidates = (await db
      .prepare(
        `SELECT j.id, j.status, coalesce(j.due_date, j.created_at) AS due_at
           FROM jobs j
           JOIN lists l ON l.id = j.list_id
          WHERE l.household_id = ?
            AND l.period = 'one-off'
            AND j.status IN (${OPEN_STATUSES})
            AND (
              j.status = 'under_review'
              OR NOT EXISTS (
                SELECT 1 FROM reviews r
                 WHERE r.job_id = j.id AND r.kind = 'takeover' AND r.status = 'pending'
              )
            )`,
      )
      .all(householdId)) as any[];

    const oneOff = oneOffCandidates.filter((row) => {
      const dueDay = localDateOf(new Date(row.due_at), "UTC");
      return addDaysToLocalDate(dueDay, ONE_OFF_GRACE_DAYS) <= localDate;
    });

    const byId = new Map<string, RetirableJob>();
    for (const row of scheduled) {
      byId.set(row.id, { id: row.id, status: row.status, reason: row.reason });
    }
    for (const row of oneOff) {
      // A one-off job can never appear in the scheduled set (different period),
      // but the guard keeps this a merge rather than an overwrite.
      if (byId.has(row.id)) continue;
      byId.set(row.id, { id: row.id, status: row.status, reason: "stale" });
    }

    let lostCount = 0;
    const now = new Date().toISOString();

    for (const job of byId.values()) {
      // D11: submitted work is not stale, it is finished as far as the helper is
      // concerned. Auto-approval happens after this transaction, through the one
      // payout path; only genuinely open work is lost here.
      if (job.status === "under_review") continue;

      if (await resolveLostJob(db, job.id, job.reason, now, requestId)) lostCount += 1;
    }

    // A dead slate has no replacement list, so nothing will close its lists on
    // the normal path (D14). Driven from `lists`, not from the open jobs above:
    // a deactivated slate whose last list is fully completed contributes no open
    // jobs, and would otherwise stay "active" — counting as current on the
    // dashboard and the kiosk forever. The one-off hidden list is excluded
    // because its `slate_id` is a synthetic key with no slate row behind it.
    await db
      .prepare(
        `UPDATE lists SET status = 'closed'
          WHERE household_id = ?
            AND status = 'active'
            AND period <> 'one-off'
            AND slate_id IS NOT NULL
            AND slate_id NOT IN (SELECT id FROM slates WHERE is_active = 1)`,
      )
      .run(householdId);

    return { retirable: [...byId.values()], lost: lostCount };
  });

  let autoApproved = 0;
  for (const job of retirable) {
    if (job.status !== "under_review") continue;
    // completeJob owns the pay-once guard; running this twice cannot pay twice.
    const result = await completeJob(job.id, {
      auto: true,
      reason: AUTO_APPROVAL_DETAILS[job.reason],
      requestId,
    });
    if (result.firstCompletion) {
      autoApproved += 1;
      // P1: tell the worker their submitted chore was auto-approved. This runs
      // after the business transaction above has committed (N4); `result.job` is
      // the full row, so no extra query is needed. The publisher never throws.
      if (result.job?.assigned_to) {
        await publishNotification({
          householdId,
          type: "job_auto_approved",
          payload: {
            jobId: job.id,
            jobName: result.job.name,
            points: result.pointsAwarded,
            reason: job.reason,
          },
          audience: { kind: "user", userId: result.job.assigned_to },
          dedupeKey: `auto_approved:${job.id}`,
          requestId,
        });
      }
    }
  }

  return { lost, autoApproved };
}
