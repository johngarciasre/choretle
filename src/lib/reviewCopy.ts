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
