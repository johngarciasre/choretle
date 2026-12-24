import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb, withTx } from "@/db";
import { error } from "@/lib/logger.server";
import { canAuthor, verifyAuth } from "@/lib/auth";
import {
  getHouseholdPointsSettings,
  getStoredHouseholdPointsSettings,
  type HouseholdPointsSettings,
} from "@/lib/points/settings";

/**
 * Household points switches and rates (points-economy plan §3, §6).
 *
 * Leader-only, adult session only. The row is the whole contract, so a client
 * may send any subset of the camelCase names and gets the merged row back.
 *
 * Two rules are enforced server-side rather than trusted from the UI:
 *
 *   - the negative-balance parent and its two subs never disagree: both subs
 *     off turns the parent off, and turning the parent on while both subs are
 *     off turns both on (the subs keep their stored state when the parent goes
 *     off, so they come back checked);
 *   - turning points off is destructive and needs an explicit confirmation.
 *     The ledger delete and the totals reset run in the same transaction as the
 *     settings write.
 */

const BOOLEAN_KEYS = [
  "pointsEnabled",
  "leaderboardEnabled",
  "feesEnabled",
  "penaltiesEnabled",
  "boostEnabled",
  "negativeBalanceEnabled",
  "negativeFromUndos",
  "negativeFromLost",
  "uncompletionPenaltyEnabled",
  "fullForgivenessEnabled",
  "awardsEnabled",
  "unicornEnabled",
  "couponsEnabled",
] as const;

const RATE_KEYS = [
  "assignmentFeePct",
  "verificationFeePct",
  "lossPenaltyPct",
  "uncompletionWorkerPenaltyPct",
  "falseVerificationPenaltyPct",
] as const;

const EXTRA_KEYS = ["selfAssignLossExtraPoints", "seasonLengthWeeks"] as const;

const SETTING_KEYS = new Set<string>([
  ...BOOLEAN_KEYS,
  ...RATE_KEYS,
  ...EXTRA_KEYS,
]);

const CONFIRM_KEY = "confirmPointsOff";

const POINTS_OFF_MESSAGE =
  "Turning points off deletes the household's points history; confirm to continue.";

type SettingsKey = keyof HouseholdPointsSettings;

const COLUMN: Record<SettingsKey, string> = {
  pointsEnabled: "points_enabled",
  leaderboardEnabled: "leaderboard_enabled",
  feesEnabled: "fees_enabled",
  penaltiesEnabled: "penalties_enabled",
  boostEnabled: "boost_enabled",
  negativeBalanceEnabled: "negative_balance_enabled",
  negativeFromUndos: "negative_from_undos",
  negativeFromLost: "negative_from_lost",
  uncompletionPenaltyEnabled: "uncompletion_penalty_enabled",
  fullForgivenessEnabled: "full_forgiveness_enabled",
  assignmentFeePct: "assignment_fee_pct",
  verificationFeePct: "verification_fee_pct",
  lossPenaltyPct: "loss_penalty_pct",
  uncompletionWorkerPenaltyPct: "uncompletion_worker_penalty_pct",
  falseVerificationPenaltyPct: "false_verification_penalty_pct",
  selfAssignLossExtraPoints: "self_assign_loss_extra_points",
  awardsEnabled: "awards_enabled",
  unicornEnabled: "unicorn_enabled",
  couponsEnabled: "coupons_enabled",
  seasonLengthWeeks: "season_length_weeks",
};

const SETTING_ORDER = Object.keys(COLUMN) as SettingsKey[];

function isIntegerInRange(value: unknown, min: number, max: number): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Merge a partial request over the current row and apply the parent/sub
 * invariants. Validates the *final* state, never the request in isolation.
 */
function resolveSettings(
  current: HouseholdPointsSettings,
  body: Record<string, unknown>,
): { settings: HouseholdPointsSettings } | { error: string } {
  const next: HouseholdPointsSettings = { ...current };

  for (const key of Object.keys(body)) {
    if (key === CONFIRM_KEY) continue;
    if (!SETTING_KEYS.has(key)) return { error: `Unknown setting: ${key}` };
  }

  for (const key of BOOLEAN_KEYS) {
    if (!(key in body)) continue;
    if (typeof body[key] !== "boolean") {
      return { error: `${key} must be a boolean` };
    }
    next[key] = body[key] as boolean;
  }

  for (const key of RATE_KEYS) {
    if (!(key in body)) continue;
    if (!isIntegerInRange(body[key], 0, 100)) {
      return { error: `${key} must be an integer between 0 and 100` };
    }
    next[key] = body[key] as number;
  }

  if ("selfAssignLossExtraPoints" in body) {
    if (!isIntegerInRange(body.selfAssignLossExtraPoints, 0, Number.MAX_SAFE_INTEGER)) {
      return { error: "selfAssignLossExtraPoints must be a non-negative integer" };
    }
    next.selfAssignLossExtraPoints = body.selfAssignLossExtraPoints as number;
  }

  if ("seasonLengthWeeks" in body) {
    if (!isIntegerInRange(body.seasonLengthWeeks, 1, Number.MAX_SAFE_INTEGER)) {
      return { error: "seasonLengthWeeks must be an integer of at least 1" };
    }
    next.seasonLengthWeeks = body.seasonLengthWeeks as number;
  }

  // The two rules depend on what the request asked for, not just on the merged
  // numbers. Turning the parent on is an explicit request (`true` in the body),
  // so with both subs off it checks both. Turning both subs off without that is
  // what turns the parent off. This is what keeps the parent's own toggle and
  // the subs' stored state from contradicting each other.
  if (!next.negativeFromUndos && !next.negativeFromLost) {
    if (body.negativeBalanceEnabled === true) {
      next.negativeFromUndos = true;
      next.negativeFromLost = true;
    } else {
      next.negativeBalanceEnabled = false;
    }
  }

  return { settings: next };
}

async function GET(request: NextRequest, { params }: { params: Promise<{ householdId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const householdId = (await params).householdId;
    if (householdId !== auth.householdId) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    return NextResponse.json(await getHouseholdPointsSettings(householdId));
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Points settings GET failed");
    return NextResponse.json({ error: "Failed to fetch points settings" }, { status: 500 });
  }
}

async function PUT(request: NextRequest, { params }: { params: Promise<{ householdId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const db = getDb();
    if (!db) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const householdId = (await params).householdId;
    if (householdId !== auth.householdId) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "A settings object is required" }, { status: 400 });
    }

    // Merge (and decide the points-off confirmation) against the **stored** row.
    // `getHouseholdPointsSettings` folds `leaderboard_enabled` down while points
    // are off, so merging against it would persist that folded value and erase
    // the leader's choice the next time points are turned back on.
    const current = await getStoredHouseholdPointsSettings(householdId, db);
    const resolved = resolveSettings(current, body);
    if ("error" in resolved) {
      return NextResponse.json({ error: resolved.error }, { status: 400 });
    }
    const next = resolved.settings;

    const turningOff = current.pointsEnabled && !next.pointsEnabled;
    if (turningOff && body[CONFIRM_KEY] !== true) {
      return NextResponse.json({ error: POINTS_OFF_MESSAGE }, { status: 409 });
    }

    const columns = SETTING_ORDER.map((key) => COLUMN[key]);
    const values = SETTING_ORDER.map((key) => next[key]);
    const updates = columns.map((column) => `${column} = excluded.${column}`).join(", ");

    await withTx(async (tx) => {
      await tx
        .prepare(
          `INSERT INTO household_points_settings (household_id, ${columns.join(", ")})
           VALUES (?, ${columns.map(() => "?").join(", ")})
           ON CONFLICT (household_id) DO UPDATE SET ${updates}`,
        )
        .run(householdId, ...values);

      if (turningOff) {
        // Same transaction as the settings write: history and cache go together.
        // Links have no household_id and no FK, so both directions must be
        // removed through the ledger they point at before the ledger rows are
        // gone; otherwise they linger (invisible under RLS) and can collide
        // with the primary key if the household is turned back on.
        await tx
          .prepare(
            `DELETE FROM points_ledger_links
              WHERE from_id IN (SELECT id FROM points_ledger WHERE household_id = ?)
                 OR to_id IN (SELECT id FROM points_ledger WHERE household_id = ?)`,
          )
          .run(householdId, householdId);
        await tx.prepare(`DELETE FROM points_ledger WHERE household_id = ?`).run(householdId);
        await tx
          .prepare(`UPDATE memberships SET points_total = 0 WHERE household_id = ?`)
          .run(householdId);
      }
    });

    return NextResponse.json(await getHouseholdPointsSettings(householdId, db));
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Points settings PUT failed");
    return NextResponse.json({ error: "Failed to update points settings" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/household/[householdId]/points-settings", withTenant(GET));
export { GET_impl as GET };
const PUT_impl = withRoute("PUT /api/household/[householdId]/points-settings", withTenant(PUT));
export { PUT_impl as PUT };
