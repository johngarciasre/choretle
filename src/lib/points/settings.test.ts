/**
 * P1b: household points settings. The defaults live in code so a missing row is
 * still usable; creation paths seed the row so a leader can change it later.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { TestHarness } from "@/__tests__/integration/harness";
import { addUserWithoutHousehold } from "@/__tests__/integration/fixtures";
import {
  DEFAULT_POINTS_SETTINGS,
  ensureHouseholdPointsSettings,
  getHouseholdPointsSettings,
  getStoredHouseholdPointsSettings,
} from "./settings";

async function seedHousehold(id = "hh-settings"): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO households (id, name, slug) VALUES (?, ?, ?)`)
    .run(id, id, id);
}

async function settingsRow(householdId: string): Promise<any> {
  return await getDb()!
    .prepare(`SELECT * FROM household_points_settings WHERE household_id = ?`)
    .get(householdId);
}

describe("household points settings", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("returns the launch defaults when the row is missing", async () => {
    await seedHousehold();

    expect(await settingsRow("hh-settings")).toBeUndefined();
    expect(await getHouseholdPointsSettings("hh-settings")).toEqual(DEFAULT_POINTS_SETTINGS);
    expect(DEFAULT_POINTS_SETTINGS).toMatchObject({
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
    });
  });

  it("maps the stored season and award columns to camelCase", async () => {
    await seedHousehold();
    await ensureHouseholdPointsSettings(getDb(), "hh-settings");
    await getDb()!
      .prepare(
        `UPDATE household_points_settings
            SET awards_enabled = false,
                unicorn_enabled = false,
                coupons_enabled = false,
                season_length_weeks = 3
          WHERE household_id = ?`,
      )
      .run("hh-settings");

    expect(await getStoredHouseholdPointsSettings("hh-settings")).toMatchObject({
      awardsEnabled: false,
      unicornEnabled: false,
      couponsEnabled: false,
      seasonLengthWeeks: 3,
    });
    // The effective read does not fold any of the new keys.
    expect(await getHouseholdPointsSettings("hh-settings")).toMatchObject({
      awardsEnabled: false,
      unicornEnabled: false,
      couponsEnabled: false,
      seasonLengthWeeks: 3,
    });
  });

  it("seeds a row on signup", async () => {
    const harness = new TestHarness();
    const signup = await harness.signUp("settings-signup@choretle.dev", "Settings");
    const householdId = signup.body.householdId;

    expect(await getHouseholdPointsSettings(householdId)).toEqual(DEFAULT_POINTS_SETTINGS);
    expect(await settingsRow(householdId)).toMatchObject({ household_id: householdId });
  });

  it("seeds a row when POST /api/household creates one", async () => {
    await addUserWithoutHousehold("settings-lonely", "settings-lonely@choretle.dev");
    const harness = new TestHarness();
    const signIn = await harness.invokeHandler("/api/auth/signin", "POST", {
      email: "settings-lonely@choretle.dev",
      password: "test",
    });
    expect(signIn.status).toBe(200);

    const created = await harness.invokeHandler("/api/household", "POST", { name: "Second home" });
    expect(created.status).toBe(200);
    const householdId = created.body.household.id;

    expect(await settingsRow(householdId)).toMatchObject({ household_id: householdId });
  });

  it("reports the leaderboard effective while points are off and restores it when points return", async () => {
    await seedHousehold();
    await ensureHouseholdPointsSettings(getDb(), "hh-settings");

    await getDb()!
      .prepare(
        `UPDATE household_points_settings
            SET points_enabled = false, leaderboard_enabled = true
          WHERE household_id = ?`,
      )
      .run("hh-settings");

    // Points off hides the competitive surface without rewriting the choice.
    expect(await getHouseholdPointsSettings("hh-settings")).toMatchObject({
      pointsEnabled: false,
      leaderboardEnabled: false,
    });
    expect(await settingsRow("hh-settings")).toMatchObject({
      points_enabled: false,
      leaderboard_enabled: true,
    });

    // Turning points back on restores the stored choice, still without a rewrite.
    await getDb()!
      .prepare(`UPDATE household_points_settings SET points_enabled = true WHERE household_id = ?`)
      .run("hh-settings");
    expect(await getHouseholdPointsSettings("hh-settings")).toMatchObject({
      pointsEnabled: true,
      leaderboardEnabled: true,
    });
    expect(await settingsRow("hh-settings")).toMatchObject({ leaderboard_enabled: true });
  });

  it("stays off when points are on but the leaderboard is stored off", async () => {
    await seedHousehold();
    await ensureHouseholdPointsSettings(getDb(), "hh-settings");

    await getDb()!
      .prepare(
        `UPDATE household_points_settings
            SET points_enabled = true, leaderboard_enabled = false
          WHERE household_id = ?`,
      )
      .run("hh-settings");

    expect(await getHouseholdPointsSettings("hh-settings")).toMatchObject({
      pointsEnabled: true,
      leaderboardEnabled: false,
    });
  });

  it("persists values and a second ensure is a no-op", async () => {
    await seedHousehold();
    await ensureHouseholdPointsSettings(getDb(), "hh-settings");

    await getDb()!
      .prepare(
        `UPDATE household_points_settings
            SET points_enabled = false,
                full_forgiveness_enabled = true,
                assignment_fee_pct = 40,
                self_assign_loss_extra_points = 3
          WHERE household_id = ?`,
      )
      .run("hh-settings");

    await ensureHouseholdPointsSettings(getDb(), "hh-settings");

    expect(await getHouseholdPointsSettings("hh-settings")).toMatchObject({
      pointsEnabled: false,
      fullForgivenessEnabled: true,
      assignmentFeePct: 40,
      selfAssignLossExtraPoints: 3,
    });
    const count = (await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM household_points_settings WHERE household_id = ?`)
      .get("hh-settings")) as any;
    expect(count.n).toBe(1);
  });
});
