/**
 * Owner-facing copy for a pending takeover (§10's copy rule).
 *
 * The queue is for the leader; the owner's sentence is consent, not judgement:
 * "Alice would like to take this" + **Release**. The word "approve" must never
 * appear on the owner's path (O4), and a unit test here pins that.
 *
 * Pure strings in a plain `.ts` module so both client components and a node test
 * can import them — the repo has no component-test harness yet, and P3 does not
 * rebuild one.
 */

/** What a job with no nameable requester falls back to. */
const SOMEONE = "Someone";

function displayName(name: string | null | undefined): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  return trimmed || SOMEONE;
}

/** The owner's button: consent to release their own work, never an approval. */
export const OWNER_RELEASE_LABEL = "Release";

/** The job page's sentence above that button. */
export function takeoverRequestPrompt(name: string | null | undefined): string {
  return `${displayName(name)} would like to take this`;
}

/** The quiet board marker: one line, no button, no colour (§10). */
export function takeoverBoardMarker(name: string | null | undefined): string {
  return `${displayName(name)} asked to take this`;
}

/**
 * A takeover's date label in the queue. The deadline is not an expiry unless
 * the row actually expired: an approved/rejected/cancelled takeover still has
 * `expires_at`, and calling that "Expired at" would state a false outcome.
 */
export function takeoverDeadlineLabel(status: string): string {
  return status === "expired" ? "Expired" : "Deadline";
}

/**
 * The reject form's submit label. A completion goes back to `doing`; a takeover
 * is declined and nothing moves, so "Send Back" would be a lie.
 */
export function rejectActionLabel(kind: "completion" | "takeover"): string {
  return kind === "takeover" ? "Decline" : "Send Back";
}

/** O8: the requester, and only the requester, may withdraw a pending item. */
export function isRequester(
  requestedBy: string | null | undefined,
  userId: string | null | undefined,
): boolean {
  return Boolean(userId) && requestedBy === userId;
}

/** What a completion review offers the viewer on the job page. */
export interface CompletionReviewActions {
  /** Approve: approvers only, and never their own submission. */
  canApprove: boolean;
  /** Send Back: approvers deciding someone else's submission. */
  canSendBack: boolean;
  /**
   * Take the submission back (O8). This is the lever an approver who did the
   * chore uses on their own work: they cannot decide it, so they withdraw it.
   */
  canWithdraw: boolean;
  /**
   * Whether to explain that someone else has to act. Only when the viewer has
   * nothing to do and a review is actually pending — the old page printed this
   * to approvers and assignees alike, and even when no row was pending at all.
   */
  showWaiting: boolean;
}

/**
 * The job page's `under_review` buttons, decided from the same facts the
 * reviews endpoint checks against.
 *
 * The regression: an approver who is *also* the assignee was shown nothing but
 * "Waiting for someone to review this chore." — they could not approve, and
 * every button was gated on `assignedTo !== userId`, so a parent who did the
 * chore had no way to act at all.
 *
 * The fix is **Withdraw**, not Send Back. §6 refuses *every* decision from the
 * assignee (`reviews/[reviewId]/route.ts:96-101`, pinned by
 * `completion-reviews.test.ts:599`): sending your own submission back is
 * withdrawal's job (O8), not a review decision. A Send Back button here would
 * render and then 403, which is the dead-end in a different costume.
 *
 * The "waiting" line also appeared when no review row was pending at all.
 */
export function completionReviewActions(input: {
  canApprove: boolean;
  userId: string | null | undefined;
  assignedTo: string | null | undefined;
  pending: { requestedBy: string | null | undefined } | null | undefined;
}): CompletionReviewActions {
  const pending = input.pending ?? null;
  const hasPending = pending !== null;
  // Two ways to be looking at your own work. An assigned job compares the
  // assignee; a legacy unassigned submission (`assigned_to` null) has no owner
  // to compare, so its pending asker is the worker — the same two cases the
  // reviews route refuses at `reviews/[reviewId]/route.ts:96-101`.
  const isOwnWork =
    (Boolean(input.assignedTo) && input.assignedTo === input.userId) ||
    (!input.assignedTo && hasPending && isRequester(pending?.requestedBy, input.userId));
  // §6: the assignee decides neither way, so both decision buttons share the
  // same exclusion. Own work is handled by Withdraw below.
  const canApprove = hasPending && input.canApprove && !isOwnWork;
  const canSendBack = hasPending && input.canApprove && !isOwnWork;
  // The requester withdraws. On an unassigned job the requester *is* the worker,
  // so `isOwnWork` and `canWithdraw` coincide there and nothing is lost.
  const canWithdraw = hasPending && isRequester(pending?.requestedBy, input.userId);
  return {
    canApprove,
    canSendBack,
    canWithdraw,
    // Nothing to wait for when nothing is pending.
    showWaiting: hasPending && !canApprove && !canSendBack && !canWithdraw,
  };
}
