/**
 * The one writer for `lost`.
 *
 * Retirement and reconcile-on-edit both need to retire open work, and two
 * copies is how a reason or an action name drifts. The update is guarded so a
 * `done` job (history and points) or a concurrent winner is out of reach, and a
 * pending takeover freezes the job until it is decided.
 *
 * P2 will read `isPenaltyLossReason` to decide which losses carry a penalty or
 * a loss fee. P0 writes no points here: administrative losses are neutral.
 */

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
): Promise<boolean> {
  const updated = (await db
    .prepare(
      `UPDATE jobs SET status = 'lost', updated_at = ?
        WHERE id = ? AND status IN ('todo','doing')
          AND NOT EXISTS (
            SELECT 1 FROM reviews r
             WHERE r.job_id = jobs.id AND r.kind = 'takeover' AND r.status = 'pending'
          )
        RETURNING id`,
    )
    .all(now, jobId)) as any[];
  if (updated.length === 0) return false;

  await db
    .prepare(
      `INSERT INTO job_history (id, job_id, action, details, user_id, created_at)
       VALUES (?, ?, 'lost', ?, NULL, ?)`,
    )
    .run(`jh-${crypto.randomUUID()}`, jobId, reason, now);
  return true;
}
