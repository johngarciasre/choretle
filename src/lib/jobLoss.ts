/**
 * The one writer for `lost`.
 *
 * Retirement and reconcile-on-edit both need to retire open work, and two
 * copies is how a reason or an action name drifts. The update is guarded so a
 * `done` job (history and points) or a concurrent winner is out of reach, and a
 * pending takeover freezes the job until it is decided.
 *
 * P2 applies the worker penalty and the loss assignment fee for penalty-eligible
 * reasons. Administrative losses stay neutral. Both awards use the caller's
 * `db`, so the status, history and ledger commit together.
 */
import { awardPoints } from "@/lib/points/award";
import { currentRequestId } from "@/db/tenant";
import { assignmentFee, lossPenalty } from "@/lib/points/score";
import { getHouseholdPointsSettings } from "@/lib/points/settings";

/** Why a job was retired. Recorded verbatim in `job_history.details`. */
export type LossReason = "superseded" | "slate_inactive" | "stale" | "removed_from_slate";

/**
 * Only a loss the worker could have prevented is penalty-eligible.
 * `slate_inactive` and `removed_from_slate` are administrative decisions the
 * worker had no part in; they must stay neutral.
 */
export function isPenaltyLossReason(reason: LossReason | string): boolean {
  return reason === "superseded" || reason === "stale";
}

/**
 * Mark one job `lost` and record why.
 *
 * `status IN ('todo','doing')` in the WHERE is what keeps `done` (and a `lost`
 * decided by a concurrent caller) out of reach. Returns whether it happened.
 */
export async function resolveLostJob(
  db: any,
  jobId: string,
  reason: LossReason,
  now: string = new Date().toISOString(),
  requestId?: string | null,
): Promise<boolean> {
  const rid = requestId ?? currentRequestId() ?? null;
  const updated = (await db
    .prepare(
      `UPDATE jobs SET status = 'lost', updated_at = ?
        WHERE id = ? AND status IN ('todo','doing')
          AND NOT EXISTS (
            SELECT 1 FROM reviews r
             WHERE r.job_id = jobs.id AND r.kind = 'takeover' AND r.status = 'pending'
          )
        RETURNING id, assigned_to, assigned_by, points_base, points_adjustment,
                  completion_cycle, list_id`,
    )
    .all(now, jobId)) as any[];
  if (updated.length === 0) return false;

  const job = updated[0];

  await db
    .prepare(
      `INSERT INTO job_history (id, job_id, action, details, user_id, created_at, request_id)
       VALUES (?, ?, 'lost', ?, NULL, ?, ?)`,
    )
    .run(`jh-${crypto.randomUUID()}`, jobId, reason, now, rid);

  if (isPenaltyLossReason(reason)) {
    const list = (await db
      .prepare(`SELECT household_id FROM lists WHERE id = ?`)
      .get(job.list_id)) as any;
    if (list?.household_id) {
      const settings = await getHouseholdPointsSettings(list.household_id, db);
      const cycle = job.completion_cycle ?? 0;
      let penaltyLedgerId: string | null = null;

      if (settings.penaltiesEnabled && job.assigned_to) {
        let penalty = lossPenalty(
          job.points_base ?? 0,
          job.points_adjustment ?? 0,
          settings.lossPenaltyPct,
        );
        if (job.assigned_by && job.assigned_by === job.assigned_to) {
          penalty += settings.selfAssignLossExtraPoints;
        }
        if (penalty > 0) {
          const award = await awardPoints({
            db,
            householdId: list.household_id,
            userId: job.assigned_to,
            kind: "loss_penalty",
            points: -penalty,
            jobId,
            cycle,
            source: "loss",
            note: `Lost (${reason})`,
            requestId: rid,
          });
          penaltyLedgerId = award.ledgerId;
        }
      }

      // A self-assigned loss pays no fee; a rotation/system job has nobody to
      // pay. The fee points back at the penalty that triggered it.
      if (settings.feesEnabled && job.assigned_by && job.assigned_by !== job.assigned_to) {
        const fee = assignmentFee(
          (job.points_base ?? 0) + (job.points_adjustment ?? 0),
          settings.assignmentFeePct,
        );
        if (fee > 0) {
          await awardPoints({
            db,
            householdId: list.household_id,
            userId: job.assigned_by,
            kind: "assignment",
            points: fee,
            jobId,
            cycle,
            source: "loss",
            note: `Loss assignment fee (${reason})`,
            previousTransactionId: penaltyLedgerId,
            requestId: rid,
          });
        }
      }
    }
  }

  return true;
}
