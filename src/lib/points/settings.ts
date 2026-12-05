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
};

export async function getHouseholdPointsSettings(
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
