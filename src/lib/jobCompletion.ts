/**
 * Completing a job has exactly one implementation.
 *
 * The job route and (from P5) the tick both mark work done, award points and
 * write history. Two copies of "award points once" is how someone gets paid
 * twice, and it is the kind of bug that only shows up as a leaderboard nobody
 * trusts.
 *
 * `completed_at` is the idempotency key: it is set when a job first reaches
 * `done` and never cleared, because `done` is terminal. The UPDATE is written so
 * that only the first writer wins, which also makes this safe when two requests
 * race for the same job.
 *
 * O7 lives here: any review still pending on a job that has just been closed is
 * resolved before the payout — pending takeovers are cancelled, and a pending
 * completion review is approved as the system's. Without that, a leader could
 * approve a takeover of already-paid terminal work, which is a credit dispute
 * through a side door. The resolution goes through `applyReview` so there is
 * still only one writer; see the note on that call for why it cannot recurse.
 */
import { getDb } from "@/db";
import { resolvePendingReviewsForCompletedJob } from "@/lib/review";
import { error as logError } from "@/lib/logger.server";

export interface CompleteJobResult {
  /** The row after the transition, or null when the job does not exist. */
  job: Record<string, any> | null;
  /** True only for the call that actually moved the job to done. */
  firstCompletion: boolean;
  pointsAwarded: number;
}

export interface CompleteJobOptions {
  /**
   * System transition: the chore was submitted for review and nobody looked
   * before the next interval (D11). Recorded as `auto_approved` in history so
   * the leader digest can find it.
   */
  auto?: boolean;
  /** Human-readable history detail for a system transition. */
  reason?: string;
  /** Who to credit in `job_history`; null for a system transition. */
  actorId?: string | null;
}

export async function completeJob(
  jobId: string,
  actorIdOrOptions: string | null | CompleteJobOptions = {},
  maybeOptions: CompleteJobOptions = {},
): Promise<CompleteJobResult> {
  // Both call shapes are supported: completeJob(id, userId) from the route and
  // completeJob(id, { auto: true, reason }) from the tick.
  const options: CompleteJobOptions =
    typeof actorIdOrOptions === "string" || actorIdOrOptions === null
      ? { ...maybeOptions, actorId: actorIdOrOptions }
      : actorIdOrOptions;

  const db = getDb();
  if (!db) return { job: null, firstCompletion: false, pointsAwarded: 0 };

  const before = await db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
  if (!before) return { job: null, firstCompletion: false, pointsAwarded: 0 };
  if (before.status === "done") {
    return { job: before, firstCompletion: false, pointsAwarded: 0 };
  }

  const now = new Date().toISOString();

  // A pool chore has no owner, and `done` is terminal: completing it without a
  // claim used to leave nobody to pay. Claim it to the person who did the work:
  // the requester of the completed submission if there is one, otherwise the
  // actor. If neither exists there is no honest person to pay, so refuse rather
  // than close a job that can never be paid.
  let claimTarget: string | null = null;
  if (!before.assigned_to) {
    const submission = (await db
      .prepare(
        `SELECT requested_by FROM reviews
          WHERE job_id = ? AND kind = 'completion'
          ORDER BY created_at DESC LIMIT 1`,
      )
      .get(jobId)) as any;
    claimTarget = submission?.requested_by ?? options.actorId ?? null;
    if (!claimTarget) {
      logError(
        { jobId },
        "[jobCompletion] refusing to complete an unassigned job with nobody to pay",
      );
      return { job: before, firstCompletion: false, pointsAwarded: 0 };
    }
  }

  const updated = await db.prepare(
    `UPDATE jobs
        SET status = 'done',
            assigned_to = COALESCE(assigned_to, ?),
            completed_at = coalesce(completed_at, ?),
            reviewed_at = CASE WHEN verify_required = 1 AND reviewed_at IS NULL THEN ? ELSE reviewed_at END,
            updated_at = ?
      WHERE id = ? AND status IN ('todo', 'doing', 'under_review')
      RETURNING *`,
  ).get(claimTarget, now, now, now, jobId) as any;

  // Lost the race, or the job was retired out from under us: `lost` is
  // terminal (D4/D9) and pays nothing, so it must not reach the payout below.
  if (!updated) {
    const current = await db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
    return { job: current ?? before, firstCompletion: false, pointsAwarded: 0 };
  }

  const firstCompletion = !before.completed_at;

  // O7: this call is the one that moved the job, so it is the one that clears
  // the queue for it. The row is decided before any effect, so the completion
  // row resolved here cannot re-enter `applyReview` for this same job: the
  // nested `completeJob` early-returns on the `done` status set above, and the
  // payout below is the only one that runs.
  //
  // A cleanup failure must not escape: `done` is terminal and `completed_at` is
  // the pay-once key, so a job left done-but-unpaid by a throw here could never
  // be retried. A pending row that survives is a queue item a decision can
  // still clear; an unpayable completion is not recoverable.
  try {
    await resolvePendingReviewsForCompletedJob(jobId);
  } catch (err) {
    logError(
      { err: String(err), stack: (err as Error).stack, jobId },
      "[jobCompletion] O7 cleanup failed; completion still pays, pending reviews remain",
    );
  }

  // The claim happened in the same statement that completed the job; record it
  // before the completion row so the history reads in the order it occurred.
  if (!before.assigned_to && updated.assigned_to) {
    await db.prepare(
      `INSERT INTO job_history (id, job_id, action, details, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      `jh-${crypto.randomUUID()}`,
      jobId,
      "claimed",
      "Auto-claimed on completion",
      claimTarget,
      now,
    );
  }

  await db.prepare(
    `INSERT INTO job_history (id, job_id, action, details, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    `jh-${crypto.randomUUID()}`,
    jobId,
    options.auto ? "auto_approved" : `status_${before.status}_to_done`,
    options.reason ?? (options.auto
      ? "Auto-approved at the next interval"
      : `Status changed from ${before.status} to done`),
    options.actorId ?? null,
    now,
  );

  let pointsAwarded = 0;
  if (firstCompletion && updated.assigned_to) {
    const list = await db.prepare(`SELECT household_id FROM lists WHERE id = ?`).get(updated.list_id) as any;
    if (list?.household_id) {
      pointsAwarded = updated.points || 0;
      await db.prepare(
        `UPDATE memberships SET points_total = points_total + ? WHERE user_id = ? AND household_id = ?`,
      ).run(pointsAwarded, updated.assigned_to, list.household_id);
    }
  }

  return { job: updated, firstCompletion, pointsAwarded };
}
