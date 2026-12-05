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
import { awardPoints } from "@/lib/points/award";
import { assignmentFee, resolveJobPoints } from "@/lib/points/score";
import { loadPricingContext, pricingFor } from "@/lib/points/pricing";
import { getHouseholdPointsSettings } from "@/lib/points/settings";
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
  /**
   * Explicit claimant for an unassigned job, for a caller that already knows
   * who did the work — `applyReview` approving a completion.
   *
   * `undefined` keeps the default resolution (a submitted job credits its
   * review requester or history submitter, otherwise the actor). A `string`
   * claims to exactly that person regardless of the job's current status, which
   * is what survives a send-back racing the approval. `null` says the caller
   * knows there is no requester: try the history submitter, then refuse — never
   * fall back to `actorId`, or an approver would be paid for someone else's work.
   */
  claimToId?: string | null;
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
  // claim used to leave nobody to pay. Claim it to the person who did the work.
  //
  // Only a job that is actually in the submitted state may credit its requester.
  // A rejected/withdrawn submission also leaves a `completion` review behind, so
  // consulting reviews unconditionally would pay whoever submitted last time,
  // not whoever did the work now. `requested_by` is nullable on legacy rows;
  // those fall back to the submitter recorded in history, and if there is no
  // identifiable person the completion is refused rather than paying the
  // approver.
  let claimTarget: string | null = null;
  if (!before.assigned_to) {
    const historySubmitter = async (): Promise<string | null> => {
      // The legacy collection route can move a job to `under_review` without
      // writing a review row; its submitter is still in history.
      const history = (await db
        .prepare(
          `SELECT user_id FROM job_history
            WHERE job_id = ? AND action = 'status_doing_to_under_review'
              AND user_id IS NOT NULL
            ORDER BY created_at DESC LIMIT 1`,
        )
        .get(jobId)) as any;
      return history?.user_id ?? null;
    };

    if (options.claimToId !== undefined) {
      // A review decision names the worker explicitly. It must not depend on
      // the status read here: a send-back can move `under_review -> doing`
      // between deciding the row and completing it.
      claimTarget = options.claimToId ?? (await historySubmitter());
    } else if (before.status === "under_review") {
      // Pending covers the tick's auto-approval; approved covers a human
      // decision, because `applyReview` decides the row before calling here.
      const review = (await db
        .prepare(
          `SELECT requested_by FROM reviews
            WHERE job_id = ? AND kind = 'completion'
              AND status IN ('pending', 'approved')
              AND requested_by IS NOT NULL
            ORDER BY created_at DESC LIMIT 1`,
        )
        .get(jobId)) as any;
      claimTarget = review?.requested_by ?? null;

      if (!claimTarget) claimTarget = await historySubmitter();
    } else {
      // todo/doing: the actor completed it directly. Never a stale review.
      claimTarget = options.actorId ?? null;
    }

    if (!claimTarget) {
      logError(
        { jobId },
        "[jobCompletion] refusing to complete an unassigned job with nobody to pay",
      );
      return { job: before, firstCompletion: false, pointsAwarded: 0 };
    }
  }

  // A first assignment is re-priced for the person who now owns the work, in
  // the same guarded UPDATE that claims it. Without this, a pool job completed
  // by someone with a boost or adjustment paid the un-boosted pool snapshot.
  let claimPrice: { adjustment: number; boostPct: number; points: number } | null = null;
  if (!before.assigned_to && claimTarget) {
    const list = (await db
      .prepare(`SELECT household_id FROM lists WHERE id = ?`)
      .get(before.list_id)) as any;
    if (list?.household_id) {
      const context = await loadPricingContext(
        db,
        list.household_id,
        before.slate_task_id ? [before.slate_task_id] : [],
      );
      const price = pricingFor(context)(before.slate_task_id ?? "", claimTarget);
      claimPrice = {
        adjustment: price.adjustment,
        boostPct: price.boostPct,
        points: resolveJobPoints(before.points_base ?? 0, price.adjustment, price.boostPct),
      };
    }
  }

  const updated = await db.prepare(
    `UPDATE jobs
        SET status = 'done',
            assigned_to = COALESCE(assigned_to, ?),
            assigned_by = CASE WHEN assigned_to IS NULL THEN ? ELSE assigned_by END,
            points_adjustment = CASE WHEN assigned_to IS NULL THEN ? ELSE points_adjustment END,
            points_bonus_pct = CASE WHEN assigned_to IS NULL THEN ? ELSE points_bonus_pct END,
            points = CASE WHEN assigned_to IS NULL THEN ? ELSE points END,
            completed_at = coalesce(completed_at, ?),
            reviewed_at = CASE WHEN verify_required = 1 AND reviewed_at IS NULL THEN ? ELSE reviewed_at END,
            updated_at = ?
      WHERE id = ? AND status IN ('todo', 'doing', 'under_review')
      RETURNING *`,
  ).get(
    claimTarget,
    claimTarget,
    claimPrice?.adjustment ?? before.points_adjustment ?? 0,
    claimPrice?.boostPct ?? before.points_bonus_pct ?? 0,
    claimPrice?.points ?? before.points ?? 0,
    now,
    now,
    now,
    jobId,
  ) as any;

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
      const award = await awardPoints({
        householdId: list.household_id,
        userId: updated.assigned_to,
        kind: "work",
        points: updated.points ?? 0,
        jobId: updated.id,
        cycle: updated.completion_cycle ?? 0,
        actorId: options.actorId ?? null,
        source: options.auto ? "auto_approval" : "completion",
        note: `Completed ${updated.name ?? jobId}`,
      });
      pointsAwarded = award.pointsAwarded;

      // The assignment fee is separate from the worker's pay: a self-assigned
      // completion pays the worker as the assigner too. `assigned_by` is NULL
      // for rotation/system work, which pays nobody a fee.
      if (updated.assigned_by) {
        const settings = await getHouseholdPointsSettings(list.household_id);
        if (settings.feesEnabled) {
          const fee = assignmentFee(updated.points ?? 0, settings.assignmentFeePct);
          await awardPoints({
            householdId: list.household_id,
            userId: updated.assigned_by,
            kind: "assignment",
            points: fee,
            jobId: updated.id,
            cycle: updated.completion_cycle ?? 0,
            actorId: options.actorId ?? null,
            source: "completion",
            note: `Assignment fee for ${updated.name ?? jobId}`,
          });
        }
      }
    }
  }

  return { job: updated, firstCompletion, pointsAwarded };
}
