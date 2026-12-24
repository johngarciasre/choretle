/**
 * The single writer for a review decision.
 *
 * A review is a **proposed state change awaiting a decision**, not "a
 * completion" (O1). Everything a decision does — approving work, sending it
 * back, moving a job to another owner, refusing a stale request — happens here,
 * and nowhere else (O2). Two copies of "award points once" is how a leaderboard
 * stops being trusted.
 *
 * Two invariants this file exists to hold:
 *
 *   1. **Decide the row before applying the effect.** The guarded
 *      `UPDATE ... WHERE status = 'pending'` is the race guard for a leader and
 *      an owner deciding at the same moment: one wins, the other gets
 *      `applied: false`. It also stops `completeJob()`'s O7 cleanup from
 *      re-entering this function through its own completion row — the row is
 *      already decided by the time the effect runs.
 *   2. **Re-assert the precondition at decision time.** A takeover approval
 *      checks the job's status, its current owner and the target's membership in
 *      the *same* statement that moves `assigned_to`. A stale request resolves
 *      (`expired`); it never moves work.
 *
 * `job_history` format for an effect, chosen once and used everywhere in this
 * file:
 *
 *     review <kind> <decision> (source: <source>)[: <reason>]
 *
 * e.g. `review takeover approved (source: leader)` or, with a note,
 * `review completion rejected (source: leader): not actually done`.
 * The actor goes in `job_history.user_id` (`null` for the tick). Completion
 * approval delegates to `completeJob()`, which owns its own `job_history` row;
 * this file passes the same string as its `reason`, so the source still lands in
 * `details` without a second, duplicate row. The action there is `completeJob`'s
 * own (`status_under_review_to_done` / `auto_approved`).
 *
 * Sequential on purpose: this codebase has no nested transactions
 * (`withTx` cannot be entered twice on PGlite), so the review write, the job
 * write and the history row are three independent statements. The guarded
 * UPDATE is what makes that safe.
 */
import { getDb } from "@/db";
import { currentRequestId } from "@/db/tenant";
import { completeJob } from "@/lib/jobCompletion";
import { awardPoints } from "@/lib/points/award";
import { verificationFee, resolveJobPoints } from "@/lib/points/score";
import { getHouseholdPointsSettings } from "@/lib/points/settings";
import { loadPricingContext, pricingFor } from "@/lib/points/pricing";

export type ReviewKind = "completion" | "takeover";

/** The four outcomes a decision can record. `expired` is system-only. */
export type ReviewDecision = "approved" | "rejected" | "cancelled" | "expired";

/** Who is entitled to this decision. Recorded; the caller checks the authority. */
export type ReviewSource = "leader" | "owner" | "requester" | "system";

/**
 * How long a takeover request stays open (O6): ownership defaults to "no", so
 * an abandoned request must never auto-approve. P4's expiry scan reads this
 * same TTL.
 */
export const TAKEOVER_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The `expires_at` for a takeover request made at `now` (an ISO string or a
 * `Date`), as an ISO string. Shared with P4's expiry scan so "expired" and
 * "not yet expired" can never disagree about the boundary.
 */
export function takeoverExpiresAt(now: Date | string = new Date()): string {
  const base = typeof now === "string" ? new Date(now) : now;
  return new Date(base.getTime() + TAKEOVER_TTL_MS).toISOString();
}

export interface ApplyReviewOptions {
  /** Session user; null for the tick. */
  actorId: string | null;
  /** Who is entitled to this decision — recorded, and checked by the caller. */
  source: ReviewSource;
  /** Free text from the decider, appended to the history detail. */
  reason?: string;
  /**
   * True only for `PUT /api/reviews`. The verification fee is paid for a human
   * completion decision through that endpoint alone; a Send Back or other
   * internal decision changes the row and the job but pays no fee.
   */
  viaReviewEndpoint?: boolean;
  /** Correlation id; defaults to the active request/tick scope. */
  requestId?: string | null;
}

export interface ApplyReviewResult {
  /** The review row after the decision, or `null` when no such row exists. */
  review: any | null;
  /**
   * True only for the call that actually decided a pending row. Callers map
   * `false` to `409`: somebody else (or an earlier click) got there first.
   */
  applied: boolean;
  /**
   * The job whose `status` or `assigned_to` this decision actually changed, or
   * `null` when the decision only touched the review row (a rejection of a
   * takeover, a completion approval on an already-done job, a stale approval
   * that expired instead of moving work).
   */
  changedJobId: string | null;
}

/** The one history-detail format for a review effect (see the header). */
export function reviewDetails(
  kind: ReviewKind,
  decision: ReviewDecision,
  source: ReviewSource,
  reason?: string,
): string {
  const base = `review ${kind} ${decision} (source: ${source})`;
  return reason ? `${base}: ${reason}` : base;
}

async function writeHistory(
  db: any,
  jobId: string,
  action: string,
  details: string,
  actorId: string | null,
  now: string,
  requestId: string | null,
): Promise<void> {
  // `job_history` is RLS-scoped *through* the job, so a row for a job that no
  // longer exists cannot be inserted. Reviews carry no foreign key (§4), and a
  // submitted job can be deleted (`DELETE /api/jobs`) while its completion
  // review is still pending; deciding that leftover row must still resolve the
  // review rather than fail the whole decision as a 500. A decision with no job
  // to audit lives on the review row alone.
  const job = await db.prepare(`SELECT 1 FROM jobs WHERE id = ?`).get(jobId);
  if (!job) return;
  await db
    .prepare(
      `INSERT INTO job_history (id, job_id, action, details, user_id, created_at, request_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(`jh-${crypto.randomUUID()}`, jobId, action, details, actorId, now, requestId);
}

/**
 * Apply one decision to one review.
 *
 * The effect table (§5) is the whole behaviour:
 *
 * | kind       | decision              | effect                                          |
 * |------------|-----------------------|-------------------------------------------------|
 * | completion | approved              | `completeJob(jobId, { actorId })`               |
 * | completion | rejected              | job `under_review → doing`, `review_rejected`   |
 * | completion | cancelled             | the same, `review_withdrawn`                    |
 * | completion | expired               | not used — completion reviews do not expire (O6)|
 * | takeover   | approved              | compare-and-set move, or the row expires        |
 * | takeover   | rejected              | no move, `takeover_rejected`                    |
 * | takeover   | cancelled             | no move, `takeover_withdrawn`                   |
 * | takeover   | expired               | no move, `takeover_expired`                     |
 *
 * @param reviewId the review to decide.
 * @param decision the outcome the caller has already been authorised to record.
 * @param options actor and source, recorded in the row and in history.
 * @throws when asked to record `expired` on a `completion` review. That
 *   combination is not a supported outcome (O6 keeps completion defaulting to
 *   trust); throwing is clearer than writing a status the rest of the app never
 *   reads. It is refused **before** the row is touched, so nothing is left half
 *   written.
 */
export async function applyReview(
  reviewId: string,
  decision: ReviewDecision,
  options: ApplyReviewOptions,
): Promise<ApplyReviewResult> {
  const db = getDb();
  if (!db) return { review: null, applied: false, changedJobId: null };

  const requestId = options.requestId ?? currentRequestId() ?? null;

  // Refuse the unsupported combination before mutating anything. `kind` is
  // immutable for the life of a row, so this read cannot go stale in a way that
  // matters.
  const known = (await db
    .prepare(`SELECT kind, household_id FROM reviews WHERE id = ?`)
    .get(reviewId)) as any;
  if (!known) return { review: null, applied: false, changedJobId: null };
  if (known.kind === "completion" && decision === "expired") {
    throw new Error(
      "applyReview: completion reviews do not expire (O6) — approve, reject or withdraw instead",
    );
  }

  // The source is a capability, not a display label. `decision_role` is what a
  // human sees, and `helper` can only be derived from the actor's membership.
  const decisionSource = options.source === "system" ? null : options.actorId;
  let decisionRole: "leader" | "helper" | "owner" | "requester" | "system";
  if (!decisionSource) {
    decisionRole = "system";
  } else if (options.source === "owner" || options.source === "requester") {
    decisionRole = options.source;
  } else {
    const membership = (await db
      .prepare(`SELECT role FROM memberships WHERE user_id = ? AND household_id = ?`)
      .get(decisionSource, known.household_id)) as any;
    decisionRole = membership?.role === "helper" ? "helper" : "leader";
  }

  const now = new Date().toISOString();

  // ── The race guard ────────────────────────────────────────────────────────
  // One winner. The effect below runs only for the caller that flipped the row
  // out of `pending`, and any second caller gets `applied: false` (a 409).
  const review = (await db
    .prepare(
      `UPDATE reviews
          SET status = ?, decided_at = ?, decision_source = ?, reviewer_id = ?,
              decision_role = ?, updated_at = ?
        WHERE id = ? AND status = 'pending'
        RETURNING *`,
    )
    .get(
      decision,
      now,
      decisionSource,
      options.actorId,
      decisionRole,
      now,
      reviewId,
    )) as any;
  if (!review) return { review: null, applied: false, changedJobId: null };

  const kind: ReviewKind = review.kind;
  const details = reviewDetails(kind, decision, options.source, options.reason);
  const jobId: string = review.job_id;

  // ── completion ────────────────────────────────────────────────────────────
  if (kind === "completion") {
    // A human decision on submitted work pays a verification fee, approve or
    // reject alike, once per review. Direct/auto completions never reach here.
    if (decision === "approved" || decision === "rejected") {
      const job = (await db
        .prepare(
          `SELECT assigned_to, points, completion_cycle FROM jobs WHERE id = ?`,
        )
        .get(jobId)) as any;
      if (
        options.viaReviewEndpoint === true &&
        options.source !== "system" &&
        options.actorId &&
        job &&
        job.assigned_to !== options.actorId &&
        // A legacy unassigned submission has no owner to compare, but the
        // requester approving it is still self-dealing (the route 403s it).
        !(job.assigned_to === null && options.actorId === review.requested_by)
      ) {
        const settings = await getHouseholdPointsSettings(review.household_id, db);
        if (settings.feesEnabled) {
          await awardPoints({
            householdId: review.household_id,
            userId: options.actorId,
            kind: "verification",
            points: verificationFee(job.points ?? 0, settings.verificationFeePct),
            jobId,
            reviewId,
            cycle: job.completion_cycle ?? 0,
            actorId: options.actorId,
            source: decisionRole,
            note: `Completion ${decision}`,
            requestId,
          });
        }
      }
    }

    if (decision === "approved") {
      // Never reimplement the payout: `completeJob` is the one implementation of
      // "done", and its own O7 cleanup resolves any remaining pending item on
      // this job. The row above is already decided, so that cleanup cannot
      // re-enter this branch for it — and the nested call early-returns on the
      // now-`done` job.
      const completed = await completeJob(jobId, {
        actorId: options.actorId,
        claimToId: review.requested_by ?? null,
        reason: details,
        requestId,
      });
      return {
        review,
        applied: true,
        changedJobId: completed.firstCompletion ? jobId : null,
      };
    }

    // rejected / cancelled: the work goes back to the board, nothing is paid.
    // `expired` was refused above.
    const action = decision === "rejected" ? "review_rejected" : "review_withdrawn";
    const updated = await db
      .prepare(
        `UPDATE jobs SET status = 'doing', updated_at = ?
          WHERE id = ? AND status = 'under_review'
          RETURNING id`,
      )
      .get(now, jobId) as any;
    await writeHistory(db, jobId, action, details, options.actorId, now, requestId);
    return { review, applied: true, changedJobId: updated ? jobId : null };
  }

  // ── takeover ──────────────────────────────────────────────────────────────
  if (decision !== "approved") {
    const action =
      decision === "rejected"
        ? "takeover_rejected"
        : decision === "cancelled"
          ? "takeover_withdrawn"
          : "takeover_expired";
    await writeHistory(db, jobId, action, details, options.actorId, now, requestId);
    return { review, applied: true, changedJobId: null };
  }

  // Approval is a compare-and-set. The job must still be open, still owned by
  // the person the request named, and the target must still be a member of the
  // review's household. All three checks live in the statement that moves
  // `assigned_to`, so a reassignment between request and decision cannot slip
  // between a read and a write. `=` deliberately, not `IS NOT DISTINCT FROM`: a
  // NULL `from_assignee` must not match a pool job (O9), and a NULL
  // `to_assignee` fails the membership check.
  // Re-price only when the target row is still `todo`; the CASE below re-checks
  // that at write time, so a job that became `doing` meanwhile keeps its price.
  const targetJob = (await db
    .prepare(`SELECT points_base, slate_task_id FROM jobs WHERE id = ?`)
    .get(jobId)) as any;
  const jobBase = targetJob?.points_base ?? 0;
  const pricingContext = await loadPricingContext(
    db,
    review.household_id,
    targetJob?.slate_task_id ? [targetJob.slate_task_id] : [],
  );
  const price = pricingFor(pricingContext)(targetJob?.slate_task_id ?? "", review.to_assignee);

  const moved = await db
    .prepare(
      `UPDATE jobs
          SET assigned_to = ?, assigned_by = ?,
              points_adjustment = CASE WHEN status = 'todo' THEN ? ELSE points_adjustment END,
              points_bonus_pct = CASE WHEN status = 'todo' THEN ? ELSE points_bonus_pct END,
              points = CASE WHEN status = 'todo' THEN ? ELSE points END,
              updated_at = ?
        WHERE id = ?
          AND status IN ('todo', 'doing')
          AND assigned_to = ?
          AND EXISTS (
            SELECT 1 FROM memberships m
             WHERE m.user_id = ? AND m.household_id = ?
          )
        RETURNING id`,
    )
    .get(
      review.to_assignee,
      review.to_assignee,
      price.adjustment,
      price.boostPct,
      resolveJobPoints(jobBase, price.adjustment, price.boostPct),
      now,
      jobId,
      review.from_assignee,
      review.to_assignee,
      review.household_id,
    ) as any;

  if (!moved) {
    // Stale request: resolve the row, do not move work. `decided_at` stays —
    // it records when this request was decided, which is what happened — but the
    // decision is the system's, so `reviewer_id` is cleared with the source.
    const expired = (await db
      .prepare(
        `UPDATE reviews
            SET status = 'expired', decision_source = NULL, reviewer_id = NULL,
                decision_role = 'system', updated_at = ?
          WHERE id = ? AND status = 'approved'
          RETURNING *`,
      )
      .get(now, reviewId)) as any;
    await writeHistory(
      db,
      jobId,
      "takeover_expired",
      reviewDetails("takeover", "expired", "system", options.reason),
      options.actorId,
      now,
      requestId,
    );
    return { review: expired ?? review, applied: true, changedJobId: null };
  }

  await writeHistory(db, jobId, "takeover_approved", details, options.actorId, now, requestId);
  return { review, applied: true, changedJobId: jobId };
}

/**
 * O7, from `completeJob()` only: a job that just reached `done` cannot have a
 * request against it waiting, because the work it proposes to move is already
 * paid and closed.
 *
 * - every pending `takeover` becomes `cancelled` (reason "job completed");
 * - a still-pending `completion` becomes `approved` with
 *   `decision_source = NULL` and `decision_role = 'system'`, so the tick's
 *   auto-approval resolves the row it just paid for instead of leaving it in the
 *   queue.
 *
 * Routed through `applyReview` so there is exactly one writer. **This cannot
 * recurse:** `completeJob` calls this only after it has moved the job to `done`,
 * `applyReview` decides the row before applying its effect, and the nested
 * `completeJob` for an approved completion early-returns on a `done` job (no
 * history, no payout). The payout already happened in the outer call.
 */
export async function resolvePendingReviewsForCompletedJob(jobId: string): Promise<void> {
  const db = getDb();
  if (!db) return;

  const pending = (await db
    .prepare(`SELECT id, kind FROM reviews WHERE job_id = ? AND status = 'pending' ORDER BY kind`)
    .all(jobId)) as any[];

  for (const row of pending) {
    if (row.kind === "takeover") {
      await applyReview(row.id, "cancelled", {
        actorId: null,
        source: "system",
        reason: "job completed",
      });
      continue;
    }
    await applyReview(row.id, "approved", {
      actorId: null,
      source: "system",
      reason: "job completed",
    });
  }
}

/**
 * Expire the household's abandoned takeover requests (O6/§8).
 *
 * A request whose deadline has passed is never approved — ownership defaults to
 * "no". Every row is decided through `applyReview`, so the row, its
 * `decision_source = NULL`, `decision_role = 'system'`, null reviewer and its
 * `takeover_expired` history row all get the one implementation. The
 * `status = 'pending'` guard in `applyReview` makes a second sweep a no-op: the
 * row is already decided, so it is not counted.
 *
 * `now` is a parameter, the same `string | Date` shape as `takeoverExpiresAt`,
 * and is never read from the clock here; the tick hands over its own instant so
 * a simulated day and a real one agree about the deadline. The comparison is on
 * the whole instant, never a `::date`.
 *
 * @returns the number of rows this call actually expired.
 */
export async function expireTakeovers(
  householdId: string,
  now: Date | string,
): Promise<number> {
  const db = getDb();
  if (!db) return 0;

  const iso = (typeof now === "string" ? new Date(now) : now).toISOString();
  const rows = (await db
    .prepare(
      `SELECT id FROM reviews
        WHERE household_id = ?
          AND kind = 'takeover'
          AND status = 'pending'
          AND expires_at <= ?`,
    )
    .all(householdId, iso)) as any[];

  let expired = 0;
  for (const row of rows) {
    const result = await applyReview(row.id, "expired", {
      actorId: null,
      source: "system",
    });
    // A row decided by somebody else between the select and this call reports
    // `applied: false`; it was not expired by this sweep, so it is not counted.
    if (result.applied) expired += 1;
  }
  return expired;
}

/**
 * O7's counterpart on the direct path: a leader reassigning `assigned_to` through
 * `PUT /api/jobs/[jobId]` must cancel any pending takeover on that job, or the
 * request would later approve against an owner the job no longer has and pay the
 * wrong person. Every cancellation still goes through `applyReview`, so there is
 * exactly one writer of a decision.
 *
 * The request may already have been decided by a racing approval — that caller
 * sees `applied: false` and the race itself is resolved by `applyReview`'s
 * compare-and-set. This loop simply clears whatever is still pending.
 */
export async function cancelPendingTakeoversForJob(
  jobId: string,
  options: { actorId: string | null; source: ReviewSource; reason?: string },
): Promise<void> {
  const db = getDb();
  if (!db) return;

  const pending = (await db
    .prepare(`SELECT id FROM reviews WHERE job_id = ? AND kind = 'takeover' AND status = 'pending'`)
    .all(jobId)) as any[];

  for (const row of pending) {
    await applyReview(row.id, "cancelled", {
      actorId: options.actorId,
      source: options.source,
      reason: options.reason,
    });
  }
}
