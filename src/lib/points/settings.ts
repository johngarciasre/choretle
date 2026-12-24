/**
 * Household points settings (points-economy plan §3, §5).
 *
 * One row per household. The row is seeded when the household is created, so a
 * reader normally finds it; a missing row still resolves to the launch defaults,
 * because a household that predates the seed must not lose points for a frame.
 *
 * The stored booleans are mapped to camelCase here so callers never touch a
 * snake_case column.
 */
import { getDb } from "@/db";

export interface HouseholdPointsSettings {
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
  assignmentFeePct: number;
  verificationFeePct: number;
  lossPenaltyPct: number;
  uncompletionWorkerPenaltyPct: number;
  falseVerificationPenaltyPct: number;
  selfAssignLossExtraPoints: number;
  awardsEnabled: boolean;
  unicornEnabled: boolean;
  couponsEnabled: boolean;
  seasonLengthWeeks: number;
}

/** The plan's launch settings: everything on except full forgiveness. */
export const DEFAULT_POINTS_SETTINGS: HouseholdPointsSettings = {
  pointsEnabled: true,
  leaderboardEnabled: true,
  feesEnabled: true,
  penaltiesEnabled: true,
  boostEnabled: true,
  negativeBalanceEnabled: true,
  negativeFromUndos: true,
  negativeFromLost: true,
  uncompletionPenaltyEnabled: true,
  fullForgivenessEnabled: false,
  assignmentFeePct: 25,
  verificationFeePct: 25,
  lossPenaltyPct: 25,
  uncompletionWorkerPenaltyPct: 25,
  falseVerificationPenaltyPct: 100,
  selfAssignLossExtraPoints: 1,
  awardsEnabled: true,
  unicornEnabled: true,
  couponsEnabled: true,
  seasonLengthWeeks: 2,
};

/**
 * The row exactly as stored, with no derived switches.
 *
 * A writer must merge against this, not the effective view: turning points off
 * hides the leaderboard without changing the leader's stored choice, so reading
 * the effective value here would persist `leaderboard_enabled = false` and erase
 * it on the next save.
 */
export async function getStoredHouseholdPointsSettings(
  householdId: string,
  db?: any,
): Promise<HouseholdPointsSettings> {
  const rawDb = db ?? getDb();
  if (!rawDb) return { ...DEFAULT_POINTS_SETTINGS };

  const row = (await rawDb
    .prepare(`SELECT * FROM household_points_settings WHERE household_id = ?`)
    .get(householdId)) as any;
  if (!row) return { ...DEFAULT_POINTS_SETTINGS };

  return {
    pointsEnabled: !!row.points_enabled,
    leaderboardEnabled: !!row.leaderboard_enabled,
    feesEnabled: !!row.fees_enabled,
    penaltiesEnabled: !!row.penalties_enabled,
    boostEnabled: !!row.boost_enabled,
    negativeBalanceEnabled: !!row.negative_balance_enabled,
    negativeFromUndos: !!row.negative_from_undos,
    negativeFromLost: !!row.negative_from_lost,
    uncompletionPenaltyEnabled: !!row.uncompletion_penalty_enabled,
    fullForgivenessEnabled: !!row.full_forgiveness_enabled,
    assignmentFeePct: row.assignment_fee_pct,
    verificationFeePct: row.verification_fee_pct,
    lossPenaltyPct: row.loss_penalty_pct,
    uncompletionWorkerPenaltyPct: row.uncompletion_worker_penalty_pct,
    falseVerificationPenaltyPct: row.false_verification_penalty_pct,
    selfAssignLossExtraPoints: row.self_assign_loss_extra_points,
    awardsEnabled: !!row.awards_enabled,
    unicornEnabled: !!row.unicorn_enabled,
    couponsEnabled: !!row.coupons_enabled,
    seasonLengthWeeks: row.season_length_weeks ?? DEFAULT_POINTS_SETTINGS.seasonLengthWeeks,
  };
}

/**
 * The effective settings every reader gets (plan §3): `leaderboard_enabled`
 * **requires points**. The stored column is deliberately not rewritten — turning
 * points back on restores the leader's choice — so only this read folds it.
 */
export async function getHouseholdPointsSettings(
  householdId: string,
  db?: any,
): Promise<HouseholdPointsSettings> {
  const stored = await getStoredHouseholdPointsSettings(householdId, db);
  return {
    ...stored,
    leaderboardEnabled: stored.leaderboardEnabled && stored.pointsEnabled,
  };
}

/**
 * Seed the defaults for a household that was just created. Idempotent: a second
 * call is a no-op, so it is safe on any path that may already have seeded.
 */
export async function ensureHouseholdPointsSettings(db: any, householdId: string): Promise<void> {
  if (!db) return;
  await db
    .prepare(
      `INSERT INTO household_points_settings (household_id) VALUES (?)
       ON CONFLICT (household_id) DO NOTHING`,
    )
    .run(householdId);
}
