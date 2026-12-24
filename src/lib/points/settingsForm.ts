/**
 * Pure helpers for the household points-settings form (plan §3).
 *
 * The form edits rates as strings so a leader can clear a field while typing;
 * this module turns those strings back into the validated numbers the route
 * expects, and owns the one UI rule the server also enforces: turning points off
 * needs confirmation.
 */
import type { HouseholdPointsSettings } from "./settings";

/** Rates shown as text inputs; every other field is a switch. */
export interface PointsSettingsDraft {
  pointsEnabled: boolean;
  leaderboardEnabled: boolean;
  feesEnabled: boolean;
  penaltiesEnabled: boolean;
  boostEnabled: boolean;
  negativeBalanceEnabled: boolean;
  negativeFromUndos: boolean;
  negativeFromLost: boolean;
  uncompletionPenaltyEnabled: boolean;
  fullForgivenessEnabled: boolean;
  awardsEnabled: boolean;
  unicornEnabled: boolean;
  couponsEnabled: boolean;
  assignmentFeePct: string;
  verificationFeePct: string;
  lossPenaltyPct: string;
  uncompletionWorkerPenaltyPct: string;
  falseVerificationPenaltyPct: string;
  selfAssignLossExtraPoints: string;
  seasonLengthWeeks: string;
}

export function toSettingsDraft(settings: HouseholdPointsSettings): PointsSettingsDraft {
  return {
    pointsEnabled: settings.pointsEnabled,
    leaderboardEnabled: settings.leaderboardEnabled,
    feesEnabled: settings.feesEnabled,
    penaltiesEnabled: settings.penaltiesEnabled,
    boostEnabled: settings.boostEnabled,
    negativeBalanceEnabled: settings.negativeBalanceEnabled,
    negativeFromUndos: settings.negativeFromUndos,
    negativeFromLost: settings.negativeFromLost,
    uncompletionPenaltyEnabled: settings.uncompletionPenaltyEnabled,
    fullForgivenessEnabled: settings.fullForgivenessEnabled,
    awardsEnabled: settings.awardsEnabled,
    unicornEnabled: settings.unicornEnabled,
    couponsEnabled: settings.couponsEnabled,
    assignmentFeePct: String(settings.assignmentFeePct),
    verificationFeePct: String(settings.verificationFeePct),
    lossPenaltyPct: String(settings.lossPenaltyPct),
    uncompletionWorkerPenaltyPct: String(settings.uncompletionWorkerPenaltyPct),
    falseVerificationPenaltyPct: String(settings.falseVerificationPenaltyPct),
    selfAssignLossExtraPoints: String(settings.selfAssignLossExtraPoints),
    seasonLengthWeeks: String(settings.seasonLengthWeeks),
  };
}

/** An integer in `[0, 100]`, or null when the field is not a valid percent. */
export function parsePercent(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value : null;
}

/** A non-negative integer, or null when invalid. */
export function parseNonNegativeInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/** A positive integer (at least 1), or null when invalid. */
export function parsePositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 1 ? value : null;
}

export interface SettingsPayloadResult {
  payload?: Record<string, unknown>;
  error?: string;
}

/**
 * Validate the rates and produce the PUT body. Switches and rates are sent
 * together so one save persists the whole form; the route merges them onto the
 * stored row and still enforces the parent/sub invariants.
 */
export function buildPointsSettingsPayload(
  draft: PointsSettingsDraft,
  options: { pointsWereEnabled?: boolean } = {},
): SettingsPayloadResult {
  const percentKeys = [
    "assignmentFeePct",
    "verificationFeePct",
    "lossPenaltyPct",
    "uncompletionWorkerPenaltyPct",
    "falseVerificationPenaltyPct",
  ] as const;

  const payload: Record<string, unknown> = {
    pointsEnabled: draft.pointsEnabled,
    leaderboardEnabled: draft.leaderboardEnabled,
    feesEnabled: draft.feesEnabled,
    penaltiesEnabled: draft.penaltiesEnabled,
    boostEnabled: draft.boostEnabled,
    negativeBalanceEnabled: draft.negativeBalanceEnabled,
    negativeFromUndos: draft.negativeFromUndos,
    negativeFromLost: draft.negativeFromLost,
    uncompletionPenaltyEnabled: draft.uncompletionPenaltyEnabled,
    fullForgivenessEnabled: draft.fullForgivenessEnabled,
    awardsEnabled: draft.awardsEnabled,
    unicornEnabled: draft.unicornEnabled,
    couponsEnabled: draft.couponsEnabled,
  };

  for (const key of percentKeys) {
    const value = parsePercent(draft[key]);
    if (value === null) {
      return { error: "Every rate must be a whole number between 0 and 100." };
    }
    payload[key] = value;
  }

  // The GET value is folded while points are off: a stored `true` and a stored
  // `false` both read as `false`. Sending it would overwrite the leader's choice,
  // so omit it whenever the *loaded* state had points off — including a save
  // that turns points back on in the same request.
  if (options.pointsWereEnabled === false) {
    delete payload.leaderboardEnabled;
  }

  const extra = parseNonNegativeInt(draft.selfAssignLossExtraPoints);
  if (extra === null) {
    return { error: "Self-assign loss extra must be a whole number of 0 or more." };
  }
  payload.selfAssignLossExtraPoints = extra;

  const weeks = parsePositiveInt(draft.seasonLengthWeeks);
  if (weeks === null) {
    return { error: "Season length must be a whole number of weeks, at least 1." };
  }
  payload.seasonLengthWeeks = weeks;

  return { payload };
}

/** The server requires an explicit confirmation only for an off transition. */
export function pointsOffNeedsConfirm(currentEnabled: boolean, nextEnabled: boolean): boolean {
  return currentEnabled && !nextEnabled;
}

/** The two subs stay checked but greyed while the parent switch is off. */
export function subSwitchesDisabled(parentEnabled: boolean): boolean {
  return !parentEnabled;
}
