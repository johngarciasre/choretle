/**
 * Pure points arithmetic (points-economy plan §2.1–§2.4, §6).
 *
 * No database access and no settings lookup: every rate arrives as an argument
 * and every function is a total function over numbers. Fees round down, penalties
 * round up. Callers decide which switch gates a given function; this module only
 * says what the number is once it has been decided to apply it.
 */

/** Boost is capped by the plan, not by a household setting. */
export const MAX_BOOST_PCT = 35;

/** `null`/`undefined`/NaN mean "no points", never a crash. */
function numberOrZero(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function clampBoost(boostPct: number | null | undefined): number {
  return Math.min(MAX_BOOST_PCT, Math.max(0, numberOrZero(boostPct)));
}

/** A rate is a percentage; a negative rate is zero, never a credit. */
function nonNegativePct(pct: number | null | undefined): number {
  return Math.max(0, numberOrZero(pct));
}

/**
 * The final score for completed work and both fees: the pre-boost amount is
 * clamped at zero, then boosted and floored.
 */
export function resolveJobPoints(base: number, adjustment: number, boostPct: number): number {
  const adjusted = Math.max(0, numberOrZero(base) + numberOrZero(adjustment));
  return Math.floor((adjusted * (100 + clampBoost(boostPct))) / 100);
}

/** Assignment fee: a percentage of the value, rounded down, never negative. */
export function assignmentFee(value: number, pct: number): number {
  return Math.floor((Math.max(0, numberOrZero(value)) * nonNegativePct(pct)) / 100);
}

/** Verification fee: same shape as the assignment fee. */
export function verificationFee(score: number, pct: number): number {
  return Math.floor((Math.max(0, numberOrZero(score)) * nonNegativePct(pct)) / 100);
}

/**
 * Loss penalty: a percentage of the pre-boost amount, rounded up. Losses use
 * `base + adjustment`; the boost never inflates a demerit.
 */
export function lossPenalty(base: number, adjustment: number, pct: number): number {
  const adjusted = Math.max(0, numberOrZero(base) + numberOrZero(adjustment));
  return Math.ceil((adjusted * nonNegativePct(pct)) / 100);
}

/** Un-completion worker penalty: same shape as the loss penalty. */
export function uncompletionWorkerPenalty(base: number, adjustment: number, pct: number): number {
  const adjusted = Math.max(0, numberOrZero(base) + numberOrZero(adjustment));
  return Math.ceil((adjusted * nonNegativePct(pct)) / 100);
}

/** False-verification penalty: a percentage of the fee being reversed, rounded up. */
export function falseVerificationPenalty(fee: number, pct: number): number {
  return Math.ceil((Math.max(0, numberOrZero(fee)) * nonNegativePct(pct)) / 100);
}

/**
 * Amnesty refund: wipes the debt but stops at zero. It may use points the member
 * has already re-earned, and never pushes the balance positive.
 */
export function amnestyRefund(outstandingLoss: number, currentBalance: number): number {
  return Math.min(
    Math.max(0, numberOrZero(outstandingLoss)),
    Math.max(0, -numberOrZero(currentBalance)),
  );
}

/**
 * Forgiveness refund: `amount === -1` forgives all outstanding loss; a positive
 * amount forgives at most that much and never more than is outstanding. Unlike
 * amnesty, the caller allows the balance to pass zero.
 */
export function forgivenessRefund(outstandingLoss: number, amount: number): number {
  const outstanding = Math.max(0, numberOrZero(outstandingLoss));
  if (amount === -1) return outstanding;
  return Math.min(outstanding, Math.max(0, numberOrZero(amount)));
}
