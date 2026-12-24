/**
 * Status-guarded job writes.
 *
 * A route reads a job, decides whether the change is allowed, and writes. If the
 * job completed or was retired between the read and the write, an unguarded
 * `WHERE id = ?` would rewrite a closed row after its payout. These helpers
 * re-assert the status the caller decided against in the same statement, and
 * report whether the write happened, so the route can answer 409 and stop before
 * its history/effect writes.
 */

/** The only statuses these helpers may touch. `done`/`lost` are terminal. */
const OPEN_STATUSES = new Set(["todo", "doing", "under_review"]);

/** Move an open job to a new owner, only if it is still in `expectedStatus`. */
export interface ReassignUpdate {
  /** The human who made the assignment; NULL is reserved for system paths. */
  assignedBy: string;
  /**
   * Present when the job is re-priced for its new owner: a `todo` job, or a
   * first assignment (an unassigned `doing`/`under_review` job). Once a job is
   * assigned, `doing`/`under_review` keep their locked price.
   */
  pointsBase?: number;
  pointsAdjustment?: number;
  pointsBonusPct?: number;
  points?: number;
}

export async function reassignJob(
  db: any,
  jobId: string,
  assignedTo: string,
  expectedStatus: string,
  now: string = new Date().toISOString(),
  update?: ReassignUpdate,
): Promise<boolean> {
  if (!OPEN_STATUSES.has(expectedStatus)) return false;

  const fields = ["assigned_to = ?", "updated_at = ?"];
  const values: any[] = [assignedTo, now];
  if (update) {
    fields.splice(1, 0, "assigned_by = ?");
    values.splice(1, 0, update.assignedBy);
    if (update.points !== undefined) {
      fields.push("points_base = ?", "points_adjustment = ?", "points_bonus_pct = ?", "points = ?");
      values.push(
        update.pointsBase ?? 0,
        update.pointsAdjustment ?? 0,
        update.pointsBonusPct ?? 0,
        update.points,
      );
    }
  }
  values.push(jobId, expectedStatus);

  const result = await db
    .prepare(`UPDATE jobs SET ${fields.join(", ")} WHERE id = ? AND status = ?`)
    .run(...values);
  return result.changes > 0;
}

/** Advance a status, only if the job is still in `expectedStatus`. */
export async function advanceJobStatus(
  db: any,
  jobId: string,
  expectedStatus: string,
  nextStatus: string,
  now: string = new Date().toISOString(),
): Promise<boolean> {
  if (!OPEN_STATUSES.has(expectedStatus) || !OPEN_STATUSES.has(nextStatus)) return false;
  const result = await db
    .prepare(`UPDATE jobs SET status = ?, updated_at = ? WHERE id = ? AND status = ?`)
    .run(nextStatus, now, jobId, expectedStatus);
  return result.changes > 0;
}
