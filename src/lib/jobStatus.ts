// ─── Job Status Transition Rules ─────────────────────────────────────
// One table for every writer (job detail page and the kanban board).
// "done" is terminal so points cannot be earned twice for the same job.
// "lost" is terminal too: retirement closed the job, and no person moves a
// job into it or out of it. Both `lost` and auto-approval are system
// transitions — retirement.ts writes them directly instead of asking here.

export const VALID_TRANSITIONS: Record<string, string[]> = {
  todo: ["doing", "done"],
  doing: ["todo", "done", "under_review"],
  under_review: ["doing", "done"],
  done: [],
  lost: [],
};

export function canTransition(status: string, newStatus: string): boolean {
  return VALID_TRANSITIONS[status]?.includes(newStatus) ?? false;
}

export function getValidNextStatuses(status: string): string[] {
  return VALID_TRANSITIONS[status] ?? [];
}
