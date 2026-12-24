/**
 * The camelCase job payload shared by the job routes (points-economy plan §7).
 *
 * A job row is snake_case; the API contract is camelCase. The detail GET, the
 * status PUT and the un-completion route all answer with the same shape, so the
 * one mapping lives here. Snapshot columns are included so the UI can explain a
 * final price (`base + adjustment + boost`) rather than only show it.
 */
export function serializeJob(job: any) {
  return {
    id: job.id,
    listId: job.list_id,
    name: job.name,
    description: job.description,
    points: job.points || 0,
    status: job.status,
    assignedTo: job.assigned_to || job.assignedTo,
    slateTaskId: job.slate_task_id || job.slateTaskId,
    completedAt: job.completed_at ? new Date(job.completed_at).toISOString() : null,
    dueDate: job.due_date || null,
    verifyRequired: !!job.verify_required,
    reviewedAt: job.reviewed_at ? new Date(job.reviewed_at).toISOString() : null,
    // Snapshot of how `points` was reached, and which cycle it belongs to.
    pointsBase: job.points_base ?? 0,
    pointsAdjustment: job.points_adjustment ?? 0,
    pointsBonusPct: job.points_bonus_pct ?? 0,
    completionCycle: job.completion_cycle ?? 0,
    assignedBy: job.assigned_by ?? null,
  };
}
