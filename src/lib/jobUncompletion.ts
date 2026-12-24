/**
 * The one writer for un-completion (points-economy plan §2.5, §6).
 *
 * Un-completion is the only path that moves `done -> doing`. The completed
 * cycle stays in the ledger as history; this module writes the **reversals** of
 * that cycle's work, assignment and (approval) verification rows, plus an
 * optional worker/verifier penalty. A re-completion is a new cycle (`+1`) and
 * pays fresh rows, so the old cycle's numbers are never rewritten.
 *
 * Everything happens in one transaction. The guarded `status = 'done'` UPDATE
 * is the race guard: a second caller, or a job that was never done, writes
 * nothing at all — not the reversals, not the MRU, not the history row.
 */
import { getDb, withTx } from "@/db";
import { currentRequestId } from "@/db/tenant";
import { awardPoints } from "@/lib/points/award";
import { falseVerificationPenalty, uncompletionWorkerPenalty } from "@/lib/points/score";
import { getHouseholdPointsSettings } from "@/lib/points/settings";

export interface UncompleteJobOptions {
  /** The leader performing the undo; recorded on every row and in history. */
  actorId: string;
  /** Why the completion is being undone. Required, non-blank. */
  reason: string;
  /**
   * True skips only the two penalty rows. Reversals always happen: the work,
   * assignment and verification debits were paid and must be taken back.
   */
  waivePenalty: boolean;
  /** Correlation id; defaults to the active request/tick scope. */
  requestId?: string | null;
}

export interface UncompleteJobResult {
  /** `ok` when this call moved the job; otherwise why it did not. */
  outcome: "ok" | "not_found" | "not_done";
  /** The job row after the transition (snake_case), or the current row. */
  job: Record<string, any> | null;
}

export async function uncompleteJob(
  jobId: string,
  options: UncompleteJobOptions,
): Promise<UncompleteJobResult> {
  const db = getDb();
  if (!db) return { outcome: "not_found", job: null };

  const requestId = options.requestId ?? currentRequestId() ?? null;

  return withTx(async (tx) => {
    const job = (await tx
      .prepare(
        `SELECT j.*, l.household_id
           FROM jobs j
           JOIN lists l ON l.id = j.list_id
          WHERE j.id = ?`,
      )
      .get(jobId)) as any;
    if (!job) return { outcome: "not_found" as const, job: null };
    if (job.status !== "done") return { outcome: "not_done" as const, job };

    const householdId: string = job.household_id;
    const now = new Date().toISOString();

    // Guarded transition. `reviewed_at` is cleared deliberately: it records the
    // review of the cycle that just finished, and the new cycle has not been
    // reviewed. `completion_cycle` moves so the re-completion pays a fresh
    // `(job_id, kind, cycle)` rather than colliding with the history.
    const updated = (await tx
      .prepare(
        `UPDATE jobs
            SET status = 'doing',
                completed_at = NULL,
                reviewed_at = NULL,
                completion_cycle = completion_cycle + 1,
                updated_at = ?
          WHERE id = ? AND status = 'done'
          RETURNING *`,
      )
      .get(now, jobId)) as any;
    if (!updated) {
      // Lost the race: somebody else moved it out of `done`. Nothing below runs.
      const current = (await tx.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId)) as any;
      return { outcome: "not_done" as const, job: current ?? job };
    }

    const priorCycle = job.completion_cycle ?? 0;
    const note = `Un-completed: ${options.reason}`;

    // ── Reversals (always) ───────────────────────────────────────────────────
    const reverse = async (row: any, kind: "work_reversal" | "assignment_reversal" | "verification_reversal") => {
      if (!row || !row.user_id || row.points === 0) return;
      await awardPoints({
        db: tx,
        householdId,
        userId: row.user_id,
        kind,
        points: -row.points,
        jobId,
        reviewId: kind === "verification_reversal" ? row.review_id : null,
        cycle: priorCycle,
        actorId: options.actorId,
        source: "uncompletion",
        note,
        previousTransactionId: row.id,
        requestId,
      });
    };

    const work = (await tx
      .prepare(
        `SELECT * FROM points_ledger
          WHERE job_id = ? AND kind = 'work' AND cycle = ?`,
      )
      .get(jobId, priorCycle)) as any;
    await reverse(work, "work_reversal");

    // Completion's assignment fee only. A lost job can also carry an
    // `assignment` row with `source = 'loss'`, but a lost job is never undone.
    const assignment = (await tx
      .prepare(
        `SELECT * FROM points_ledger
          WHERE job_id = ? AND kind = 'assignment' AND cycle = ? AND source = 'completion'`,
      )
      .get(jobId, priorCycle)) as any;
    await reverse(assignment, "assignment_reversal");

    // The approval fee, never a rejection fee: reverse the verification row
    // attached to the cycle's approved review, keeping its `review_id`.
    const verification = (await tx
      .prepare(
        `SELECT pl.*
           FROM points_ledger pl
           JOIN reviews r ON r.id = pl.review_id
          WHERE pl.job_id = ?
            AND pl.kind = 'verification'
            AND pl.cycle = ?
            AND r.status = 'approved'
          ORDER BY pl.created_at DESC, pl.id DESC
          LIMIT 1`,
      )
      .get(jobId, priorCycle)) as any;
    await reverse(verification, "verification_reversal");

    // ── Penalties (unless waived) ─────────────────────────────────────────────
    // Two gates. The worker penalty belongs to un-completion alone, so
    // `uncompletion_penalty_enabled` controls it. The verifier penalty is the
    // false-verification penalty (§3), which `penalties_enabled` also gates; it
    // needs both switches on. The reversals above never depend on either.
    const settings = await getHouseholdPointsSettings(householdId, tx);
    const penaltiesRequested =
      settings.uncompletionPenaltyEnabled && options.waivePenalty === false;
    let penaltiesApplied = false;
    if (penaltiesRequested) {
      const workerPenalty = uncompletionWorkerPenalty(
        job.points_base ?? 0,
        job.points_adjustment ?? 0,
        settings.uncompletionWorkerPenaltyPct,
      );
      // A cycle that never paid a `work` row (points were off at completion) has
      // nothing to penalise: the same row the reversal looked for must exist.
      if (work && job.assigned_to && workerPenalty > 0) {
        await awardPoints({
          db: tx,
          householdId,
          userId: job.assigned_to,
          kind: "uncompletion_worker_penalty",
          points: -workerPenalty,
          jobId,
          cycle: priorCycle,
          actorId: options.actorId,
          source: "uncompletion",
          note: `Un-completion worker penalty: ${options.reason}`,
          previousTransactionId: work.id,
          requestId,
        });
        penaltiesApplied = true;
      }

      // A verifier can only be penalised for a fee this cycle actually paid,
      // and only while the false-verification penalty itself is enabled.
      if (settings.penaltiesEnabled && verification && verification.user_id) {
        const verifierPenalty = falseVerificationPenalty(
          verification.points,
          settings.falseVerificationPenaltyPct,
        );
        if (verifierPenalty > 0) {
          await awardPoints({
            db: tx,
            householdId,
            userId: verification.user_id,
            kind: "uncompletion_verifier_penalty",
            points: -verifierPenalty,
            jobId,
            reviewId: verification.review_id,
            cycle: priorCycle,
            actorId: options.actorId,
            source: "uncompletion",
            note: `Un-completion verifier penalty: ${options.reason}`,
            previousTransactionId: verification.id,
            requestId,
          });
          penaltiesApplied = true;
        }
      }
    }

    // ── MRU (success only) ────────────────────────────────────────────────────
    // Records the leader's last Waive choice so the next un-completion can
    // default to it. A refusal above returns before this statement.
    await tx
      .prepare(
        `UPDATE memberships
            SET last_waive_uncompletion_penalty = ?
          WHERE user_id = ? AND household_id = ?`,
      )
      .run(options.waivePenalty ? 1 : 0, options.actorId, householdId);

    // ── History ───────────────────────────────────────────────────────────────
    // Say what actually happened: a waived undo was waived, a switch-off
    // disabled the penalties, a switch-on cycle with nothing chargeable applied
    // no penalties, and only a real charge says "applied". The reversals are
    // not penalties.
    const penaltyState = options.waivePenalty
      ? "penalties waived"
      : !settings.uncompletionPenaltyEnabled
        ? "penalties disabled"
        : penaltiesApplied
          ? "penalties applied"
          : "no penalties";
    await tx
      .prepare(
        `INSERT INTO job_history (id, job_id, action, details, user_id, created_at, request_id)
         VALUES (?, ?, 'uncompleted', ?, ?, ?, ?)`,
      )
      .run(
        `jh-${crypto.randomUUID()}`,
        jobId,
        `${note} (${penaltyState})`,
        options.actorId,
        now,
        requestId,
      );

    return { outcome: "ok" as const, job: updated };
  });
}
