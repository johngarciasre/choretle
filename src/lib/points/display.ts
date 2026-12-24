/**
 * Display helpers and copy for the points economy (plan §2.1, §3, §4).
 *
 * Pure strings and formatting only: no database, no React. The UI imports
 * these so a node test can pin every branch, and so the "No points" / "Allow
 * negative balances" wording lives in one place (P4b-ii reuses it).
 */

/** Ledger kinds written by `jobCompletion` and the adjustment endpoints. */
export type LedgerKind =
  | "work"
  | "assignment"
  | "verification"
  | "loss_penalty"
  | "uncompletion_worker_penalty"
  | "uncompletion_verifier_penalty"
  | "work_reversal"
  | "assignment_reversal"
  | "verification_reversal"
  | "amnesty"
  | "forgiveness"
  | "adjustment";

/** Human labels for the job-detail ledger breakdown (P4b-ii). */
export const LEDGER_KIND_LABELS: Record<LedgerKind, string> = {
  work: "Work",
  assignment: "Assignment fee",
  verification: "Verification fee",
  loss_penalty: "Loss penalty",
  uncompletion_worker_penalty: "Un-completion penalty",
  uncompletion_verifier_penalty: "Verifier un-completion penalty",
  work_reversal: "Work reversed",
  assignment_reversal: "Assignment fee reversed",
  verification_reversal: "Verification fee reversed",
  amnesty: "Amnesty",
  forgiveness: "Forgiveness",
  adjustment: "Adjustment",
};

/** True when the value means "not priced" rather than "worth zero". */
export function isNoPoints(points: number | null | undefined): boolean {
  return points === null || points === undefined;
}

/**
 * `null`/`undefined` are "No points"; `0` is a real, explicit zero. Negative
 * point values are not a task price but still render honestly.
 */
export function formatPoints(points: number | null | undefined): string {
  if (isNoPoints(points)) return "No points";
  return `${points} pts`;
}

/**
 * A zero-point task hides its badge on cards (plan §2.1); a positive price
 * shows it. `null` is "No points" text where a value is expected, never a badge.
 */
export function shouldShowPointsBadge(points: number | null | undefined): boolean {
  return typeof points === "number" && Number.isFinite(points) && points > 0;
}

export interface PointsBreakdown {
  base: number;
  adjustment: number;
  bonusPct: number;
  points: number;
}

/**
 * The job-detail breakdown, e.g. `"10 base + 5 adjustment + 50% boost = 22"`.
 *
 * Zero terms are omitted so the common "just a price" case stays readable; the
 * base is kept except when the whole price is zero, which collapses to
 * `"0 points"`. A negative adjustment renders with a minus sign.
 */
export function formatBreakdown({
  base,
  adjustment,
  bonusPct,
  points,
}: PointsBreakdown): string {
  if (base === 0 && adjustment === 0) return "0 points";

  const terms: string[] = [`${base} base`];
  if (adjustment > 0) terms.push(`+ ${adjustment} adjustment`);
  else if (adjustment < 0) terms.push(`- ${Math.abs(adjustment)} adjustment`);
  if (bonusPct > 0) terms.push(`+ ${bonusPct}% boost`);

  return `${terms.join(" ")} = ${points}`;
}

/** A ledger row's one-line label, e.g. `"Assignment fee: +2"` / `"Loss penalty: -3"`. */
export function formatFee(kind: LedgerKind, points: number | null | undefined): string {
  return `${LEDGER_KIND_LABELS[kind]}: ${formatSignedPoints(points)}`;
}

/**
 * A ledger row's signed amount, e.g. `"+2"` / `"-3"`. Zero stays `"0"` rather
 * than `"+0"`, so a rounded-to-zero row is not mistaken for a gain.
 */
export function formatSignedPoints(points: number | null | undefined): string {
  const value = typeof points === "number" && Number.isFinite(points) ? points : 0;
  if (value > 0) return `+${value}`;
  return String(value);
}

/** One label plus one help line per switch and rate (plan §3). */
export interface CopyEntry {
  label: string;
  help: string;
}

export const POINTS_SETTINGS_COPY = {
  sectionTitle: "Points & Rewards",
  sectionHelp: "Points reward completed work. Every switch and rate below applies to the whole household.",

  pointsEnabled: {
    label: "Enable points",
    help: "Award points for completed work and track member balances.",
  },
  leaderboardEnabled: {
    label: "Show leaderboard",
    help: "Rank members by their points total. Hidden while points are off.",
  },
  feesEnabled: {
    label: "Charge fees",
    help: "Deduct a fee when work is assigned or verified.",
  },
  penaltiesEnabled: {
    label: "Apply penalties",
    help: "Deduct points when work is lost or un-completed.",
  },
  boostEnabled: {
    label: "Apply member boosts",
    help: "Let each member earn their personal bonus on completed work.",
  },
  uncompletionPenaltyEnabled: {
    label: "Un-completion penalty",
    help: "Charge the worker when approved work is un-completed.",
  },
  fullForgivenessEnabled: {
    label: "Full forgiveness",
    help: "Allow a leader to forgive all of a member's outstanding loss.",
  },
  awardsEnabled: {
    label: "Enable awards & seasons",
    help: "Run seasons and hand out champion, runner-up, third-place and participation awards.",
  },
  unicornEnabled: {
    label: "Award a Unicorn",
    help: "Give the parent with the most management points each season a Unicorn.",
  },
  couponsEnabled: {
    label: "Issue coupons",
    help: "Give season winners real coupons they can redeem, such as 30-minute Unicorn Time.",
  },

  negativeBalanceEnabled: {
    label: "Allow negative balances",
    help: "Let a member owe points instead of stopping at zero.",
  },
  // Parent off keeps the subs' stored state (the server restores both when the
  // parent is switched on), so these explain the two ways a balance goes under.
  negativeFromUndos: {
    label: "Allow negatives from undos",
    help: "Un-completing work can push a balance below zero.",
  },
  negativeFromLost: {
    label: "Allow negatives from losses",
    help: "Losing work can push a balance below zero.",
  },

  assignmentFeePct: {
    label: "Assignment fee",
    help: "Percent of a task's value charged when it is assigned.",
  },
  verificationFeePct: {
    label: "Verification fee",
    help: "Percent of the work's value charged to the verifier.",
  },
  lossPenaltyPct: {
    label: "Loss penalty",
    help: "Percent of the task's value charged when work is lost.",
  },
  uncompletionWorkerPenaltyPct: {
    label: "Un-completion worker penalty",
    help: "Percent charged to the worker when their work is un-completed.",
  },
  falseVerificationPenaltyPct: {
    label: "False verification penalty",
    help: "Percent of the fee charged when a verification is reversed.",
  },
  selfAssignLossExtraPoints: {
    label: "Self-assign loss extra",
    help: "Flat extra points charged when someone assigns work to themselves and loses it.",
  },
  seasonLengthWeeks: {
    label: "Season length",
    help: "How many weeks each season runs. Season 1 starts the day awards were switched on; later seasons start the day after the previous one ends. Minimum 1.",
  },

  // Turning points off is destructive: the ledger is deleted and totals reset.
  pointsOffConfirmTitle: "Turn points off?",
  pointsOffConfirmBody:
    "Turning points off deletes this household's points history and resets every balance to zero. " +
    "Tasks, slate overrides, adjustments and boosts stay, but the history cannot be recovered. " +
    "Turning points back on starts everyone at 0. This cannot be undone.",
  pointsOffConfirmAction: "Turn off and delete history",
  pointsOffCancel: "Keep points on",
  pointsOffHint: "Points are off. Turning them back on starts every member at 0.",

  // P4b-iii: short notes for the two "dark" states. One says what the switch
  // did, the other says what a hidden leaderboard does **not** mean.
  pointsOffNote: "Points are turned off. History is cleared; tasks and settings stay.",
  leaderboardOffNote: "The leaderboard is hidden; points still count.",
} as const;
