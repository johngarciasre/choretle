/**
 * P4b-i: display and copy helpers for the points economy.
 *
 * The repo has no React test harness, so all formatting and wording lives in
 * `display.ts` and is pinned here; the JSX that consumes it is checked by tsc.
 */
import { describe, expect, it } from "vitest";
import {
  formatBreakdown,
  formatFee,
  formatPoints,
  formatSignedPoints,
  isNoPoints,
  LEDGER_KIND_LABELS,
  POINTS_SETTINGS_COPY,
  shouldShowPointsBadge,
  type LedgerKind,
} from "./display";

describe("formatPoints", () => {
  it("renders 'No points' for null and undefined", () => {
    expect(formatPoints(null)).toBe("No points");
    expect(formatPoints(undefined)).toBe("No points");
  });

  it("renders an explicit zero and a positive number", () => {
    expect(formatPoints(0)).toBe("0 pts");
    expect(formatPoints(10)).toBe("10 pts");
    expect(formatPoints(-3)).toBe("-3 pts");
  });
});

describe("isNoPoints / shouldShowPointsBadge", () => {
  it("treats null and undefined as no points", () => {
    expect(isNoPoints(null)).toBe(true);
    expect(isNoPoints(undefined)).toBe(true);
    expect(isNoPoints(0)).toBe(false);
    expect(isNoPoints(5)).toBe(false);
  });

  it("hides the badge for null and zero, shows it for positive values", () => {
    expect(shouldShowPointsBadge(null)).toBe(false);
    expect(shouldShowPointsBadge(undefined)).toBe(false);
    expect(shouldShowPointsBadge(0)).toBe(false);
    expect(shouldShowPointsBadge(1)).toBe(true);
    expect(shouldShowPointsBadge(42)).toBe(true);
  });
});

describe("formatBreakdown", () => {
  it("renders base + adjustment + boost terms", () => {
    expect(
      formatBreakdown({ base: 10, adjustment: 5, bonusPct: 50, points: 22 }),
    ).toBe("10 base + 5 adjustment + 50% boost = 22");
  });

  it("omits zero adjustment and zero boost", () => {
    expect(formatBreakdown({ base: 10, adjustment: 0, bonusPct: 0, points: 10 })).toBe(
      "10 base = 10",
    );
  });

  it("omits the boost term when the boost is zero but keeps a nonzero adjustment", () => {
    expect(formatBreakdown({ base: 10, adjustment: 5, bonusPct: 0, points: 15 })).toBe(
      "10 base + 5 adjustment = 15",
    );
  });

  it("renders a negative adjustment with a minus sign", () => {
    expect(formatBreakdown({ base: 10, adjustment: -5, bonusPct: 0, points: 5 })).toBe(
      "10 base - 5 adjustment = 5",
    );
  });

  it("collapses a zero base and zero adjustment to '0 points'", () => {
    expect(formatBreakdown({ base: 0, adjustment: 0, bonusPct: 0, points: 0 })).toBe(
      "0 points",
    );
    expect(formatBreakdown({ base: 0, adjustment: 0, bonusPct: 25, points: 0 })).toBe(
      "0 points",
    );
  });

  it("keeps a zero base when there is an adjustment", () => {
    expect(formatBreakdown({ base: 0, adjustment: 4, bonusPct: 0, points: 4 })).toBe(
      "0 base + 4 adjustment = 4",
    );
  });
});

describe("ledger labels and formatFee", () => {
  const kinds: LedgerKind[] = [
    "work",
    "assignment",
    "verification",
    "loss_penalty",
    "uncompletion_worker_penalty",
    "uncompletion_verifier_penalty",
    "work_reversal",
    "assignment_reversal",
    "verification_reversal",
    "amnesty",
    "forgiveness",
    "adjustment",
  ];

  it("has a non-empty label for every ledger kind", () => {
    for (const kind of kinds) {
      expect(LEDGER_KIND_LABELS[kind]?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("formats a fee row with a signed amount", () => {
    expect(formatFee("assignment", 5)).toBe("Assignment fee: +5");
    expect(formatFee("loss_penalty", -3)).toBe("Loss penalty: -3");
    expect(formatFee("work_reversal", -10)).toBe("Work reversed: -10");
    expect(formatFee("amnesty", null)).toBe("Amnesty: 0");
  });
});

describe("POINTS_SETTINGS_COPY", () => {
  it("uses 'Allow negative balances', never 'Master'", () => {
    expect(POINTS_SETTINGS_COPY.negativeBalanceEnabled.label).toBe("Allow negative balances");
    const serialised = JSON.stringify(POINTS_SETTINGS_COPY);
    expect(serialised).not.toMatch(/master/i);
  });

  it("formats a ledger amount as a signed string", () => {
    expect(formatSignedPoints(2)).toBe("+2");
    expect(formatSignedPoints(-3)).toBe("-3");
    expect(formatSignedPoints(0)).toBe("0");
    expect(formatSignedPoints(null)).toBe("0");
    expect(formatSignedPoints(Number.NaN)).toBe("0");
  });

  it("names the loss of history in the points-off confirmation", () => {
    expect(POINTS_SETTINGS_COPY.pointsOffConfirmBody).toMatch(/deletes this household's points history/i);
    expect(POINTS_SETTINGS_COPY.pointsOffConfirmBody).toMatch(/starts everyone at 0/i);
  });

  it("uses the short dark-state notes from P4b-iii", () => {
    expect(POINTS_SETTINGS_COPY.pointsOffNote).toBe(
      "Points are turned off. History is cleared; tasks and settings stay.",
    );
    expect(POINTS_SETTINGS_COPY.leaderboardOffNote).toBe(
      "The leaderboard is hidden; points still count.",
    );
  });

  it("gives every switch and rate a label and a one-line help note", () => {
    for (const key of [
      "pointsEnabled",
      "leaderboardEnabled",
      "feesEnabled",
      "penaltiesEnabled",
      "boostEnabled",
      "uncompletionPenaltyEnabled",
      "fullForgivenessEnabled",
      "negativeBalanceEnabled",
      "negativeFromUndos",
      "negativeFromLost",
      "assignmentFeePct",
      "verificationFeePct",
      "lossPenaltyPct",
      "uncompletionWorkerPenaltyPct",
      "falseVerificationPenaltyPct",
      "selfAssignLossExtraPoints",
      "awardsEnabled",
      "unicornEnabled",
      "couponsEnabled",
      "seasonLengthWeeks",
    ] as const) {
      expect(POINTS_SETTINGS_COPY[key].label.length).toBeGreaterThan(0);
      expect(POINTS_SETTINGS_COPY[key].help.length).toBeGreaterThan(0);
    }
  });
});
