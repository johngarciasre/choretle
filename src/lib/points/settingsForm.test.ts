import { describe, expect, it } from "vitest";
import {
  buildPointsSettingsPayload,
  parseNonNegativeInt,
  parsePercent,
  pointsOffNeedsConfirm,
  subSwitchesDisabled,
  toSettingsDraft,
  type PointsSettingsDraft,
} from "./settingsForm";
import { DEFAULT_POINTS_SETTINGS } from "./settings";

function draft(overrides: Partial<PointsSettingsDraft> = {}): PointsSettingsDraft {
  return { ...toSettingsDraft(DEFAULT_POINTS_SETTINGS), ...overrides };
}

describe("toSettingsDraft", () => {
  it("turns every number into a text field", () => {
    const d = toSettingsDraft(DEFAULT_POINTS_SETTINGS);
    expect(d.assignmentFeePct).toBe("25");
    expect(d.selfAssignLossExtraPoints).toBe("1");
    expect(d.seasonLengthWeeks).toBe("2");
    expect(d.fullForgivenessEnabled).toBe(false);
  });

  it("carries the four awards settings through the draft", () => {
    const d = toSettingsDraft({
      ...DEFAULT_POINTS_SETTINGS,
      awardsEnabled: false,
      unicornEnabled: false,
      couponsEnabled: true,
      seasonLengthWeeks: 3,
    });
    expect(d.awardsEnabled).toBe(false);
    expect(d.unicornEnabled).toBe(false);
    expect(d.couponsEnabled).toBe(true);
    expect(d.seasonLengthWeeks).toBe("3");
  });
});

describe("parsePercent", () => {
  it("accepts whole numbers 0–100", () => {
    expect(parsePercent("0")).toBe(0);
    expect(parsePercent("25")).toBe(25);
    expect(parsePercent(" 100 ")).toBe(100);
  });

  it("rejects blanks, negatives, fractions and out-of-range values", () => {
    expect(parsePercent("")).toBeNull();
    expect(parsePercent("-1")).toBeNull();
    expect(parsePercent("1.5")).toBeNull();
    expect(parsePercent("101")).toBeNull();
    expect(parsePercent("abc")).toBeNull();
  });
});

describe("parseNonNegativeInt", () => {
  it("accepts zero and positive integers", () => {
    expect(parseNonNegativeInt("0")).toBe(0);
    expect(parseNonNegativeInt("12")).toBe(12);
  });

  it("rejects blanks, negatives and fractions", () => {
    expect(parseNonNegativeInt("")).toBeNull();
    expect(parseNonNegativeInt("-2")).toBeNull();
    expect(parseNonNegativeInt("2.5")).toBeNull();
  });
});

describe("buildPointsSettingsPayload", () => {
  it("builds the full payload with numeric rates", () => {
    const { payload, error } = buildPointsSettingsPayload(draft());
    expect(error).toBeUndefined();
    expect(payload).toMatchObject({
      pointsEnabled: true,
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

  it("refuses an invalid rate instead of sending NaN", () => {
    expect(buildPointsSettingsPayload(draft({ assignmentFeePct: "" })).error).toMatch(/rate/i);
    expect(buildPointsSettingsPayload(draft({ lossPenaltyPct: "101" })).error).toMatch(/rate/i);
    expect(
      buildPointsSettingsPayload(draft({ selfAssignLossExtraPoints: "-1" })).error,
    ).toMatch(/extra/i);
  });

  it("refuses a season length that is not a whole number of at least 1", () => {
    for (const bad of ["", "0", "-1", "1.5", "abc"]) {
      expect(buildPointsSettingsPayload(draft({ seasonLengthWeeks: bad })).error).toMatch(
        /season length/i,
      );
    }
    expect(
      buildPointsSettingsPayload(draft({ seasonLengthWeeks: "1" })).payload,
    ).toHaveProperty("seasonLengthWeeks", 1);
  });

  it("round-trips the awards switches", () => {
    const { payload } = buildPointsSettingsPayload(
      draft({ awardsEnabled: false, unicornEnabled: true, couponsEnabled: false }),
    );
    expect(payload).toMatchObject({
      awardsEnabled: false,
      unicornEnabled: true,
      couponsEnabled: false,
    });
  });

  it("carries a points-off state through", () => {
    const { payload } = buildPointsSettingsPayload(draft({ pointsEnabled: false }));
    expect(payload?.pointsEnabled).toBe(false);
  });

  it("omits the folded leaderboard when points were off, whether the draft turns them on or stays off", () => {
    const turningOn = buildPointsSettingsPayload(
      draft({ pointsEnabled: true, leaderboardEnabled: false }),
      { pointsWereEnabled: false },
    );
    expect(turningOn.payload).not.toHaveProperty("leaderboardEnabled");
    expect(turningOn.payload?.pointsEnabled).toBe(true);

    const stayingOff = buildPointsSettingsPayload(
      draft({ pointsEnabled: false, leaderboardEnabled: false }),
      { pointsWereEnabled: false },
    );
    expect(stayingOff.payload).not.toHaveProperty("leaderboardEnabled");
  });

  it("sends the leaderboard when points were already on", () => {
    const { payload } = buildPointsSettingsPayload(
      draft({ leaderboardEnabled: false }),
      { pointsWereEnabled: true },
    );
    expect(payload).toHaveProperty("leaderboardEnabled", false);
  });
});

describe("points-off and parent/sub rules", () => {
  it("needs confirmation only when points go from on to off", () => {
    expect(pointsOffNeedsConfirm(true, false)).toBe(true);
    expect(pointsOffNeedsConfirm(false, false)).toBe(false);
    expect(pointsOffNeedsConfirm(false, true)).toBe(false);
    expect(pointsOffNeedsConfirm(true, true)).toBe(false);
  });

  it("greys the subs exactly when the parent is off", () => {
    expect(subSwitchesDisabled(false)).toBe(true);
    expect(subSwitchesDisabled(true)).toBe(false);
  });
});
