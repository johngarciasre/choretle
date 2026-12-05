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
export async function reassignJob(
  db: any,
  jobId: string,
  assignedTo: string,
  expectedStatus: string,
  now: string = new Date().toISOString(),
): Promise<boolean> {
  if (!OPEN_STATUSES.has(expectedStatus)) return false;
  const result = await db
    .prepare(`UPDATE jobs SET assigned_to = ?, updated_at = ? WHERE id = ? AND status = ?`)
    .run(assignedTo, now, jobId, expectedStatus);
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
