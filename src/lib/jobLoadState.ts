// ─── Job page load state ─────────────────────────────────────────────
//
// The job page used to swallow every load failure into "Loading job..."
// forever: `fetchJob()` returned `null` on any non-OK response or rejection,
// and the effect only cleared `loading` inside the `.then()` that never ran
// when a request hung. A page stuck on a spinner is indistinguishable from a
// slow one, and the user has no way out but a manual reload.
//
// This module is the whole decision: given what came back (a payload, an
// HTTP status, or the absence of an answer entirely), say what the page
// should show. It is pure so the failure paths can be tested without a
// browser — the bug was in a path no test exercised.

export type JobLoadOutcome =
  | { kind: "loaded" }
  | { kind: "not-found" }
  | { kind: "unauthorized" }
  | { kind: "error"; message: string }
  | { kind: "timeout" };

/** A fetch that produced no job body and no status we could read. */
export interface JobLoadFailure {
  status?: number;
  network?: boolean;
  timedOut?: boolean;
}

/**
 * Map one job fetch to the state the page renders.
 *
 * `ok` wins over everything: a body we can use means the page loads even if
 * the companion photo request failed. 401/403 means the session is gone, which
 * is a sign-in problem, not a "this chore doesn't exist" one — sending someone
 * to a sign-in page is more useful than telling them the job vanished.
 */
export function classifyJobLoad(
  ok: boolean,
  failure: JobLoadFailure = {},
): JobLoadOutcome {
  if (ok) return { kind: "loaded" };
  if (failure.timedOut) return { kind: "timeout" };
  if (failure.status === 401 || failure.status === 403) return { kind: "unauthorized" };
  if (failure.status === 404) return { kind: "not-found" };
  // A network failure has no status at all; say so rather than blaming the job.
  if (failure.network) {
    return { kind: "error", message: "Couldn't reach the server. Check your connection and try again." };
  }
  return { kind: "error", message: "Something went wrong loading this chore." };
}

/** Human-readable copy for the page's non-loaded states. */
export function jobLoadCopy(outcome: JobLoadOutcome): {
  title: string;
  message: string;
  icon: string;
  showRetry: boolean;
  signIn: boolean;
} {
  switch (outcome.kind) {
    case "loaded":
      return { title: "", message: "", icon: "", showRetry: false, signIn: false };
    case "not-found":
      return {
        title: "Job not found",
        message: "The job you're looking for doesn't exist.",
        icon: "📝",
        showRetry: false,
        signIn: false,
      };
    case "unauthorized":
      return {
        title: "Please sign in again",
        message: "Your session has ended or this chore isn't yours to see.",
        icon: "🔒",
        showRetry: false,
        signIn: true,
      };
    case "timeout":
      return {
        title: "This is taking too long",
        message: "The server didn't answer in time.",
        icon: "⏱️",
        showRetry: true,
        signIn: false,
      };
    case "error":
      return {
        title: "Couldn't load this chore",
        message: outcome.message,
        icon: "⚠️",
        showRetry: true,
        signIn: false,
      };
  }
}
