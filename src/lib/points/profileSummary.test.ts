import { describe, expect, it } from "vitest";
import { buildPointsSummary, isForgivenessKind } from "./profileSummary";

describe("buildPointsSummary", () => {
  it("defaults every missing aggregate to zero", () => {
    const summary = buildPointsSummary({});
    expect(summary).toMatchObject({
      total: 0,
      helperEarnings: 0,
      amnestyTotal: 0,
      forgivenessTotal: 0,
      forgivenTotal: 0,
      negative: false,
      ledger: [],
    });
  });

  it("adds amnesty and forgiveness into one forgiven total and flags a negative balance", () => {
    const summary = buildPointsSummary({
      pointsTotal: -12,
      helperEarnings: 5,
      amnestyTotal: 4,
      forgivenessTotal: 3,
    });
    expect(summary.negative).toBe(true);
    expect(summary.forgivenTotal).toBe(7);
  });

  it("does not flag a zero or positive balance as negative", () => {
    expect(buildPointsSummary({ pointsTotal: 0 }).negative).toBe(false);
    expect(buildPointsSummary({ pointsTotal: 3 }).negative).toBe(false);
  });

  it("normalises ledger rows, including null fields and a null entries", () => {
    const summary = buildPointsSummary({
      ledger: [
        { id: "r1", kind: "forgiveness", points: 4, cycle: 0, source: "auto_forgiveness" },
        null,
        undefined,
      ],
    });
    expect(summary.ledger).toEqual([
      {
        id: "r1",
        kind: "forgiveness",
        points: 4,
        cycle: 0,
        source: "auto_forgiveness",
        note: null,
        createdAt: null,
        jobId: null,
        reviewId: null,
      },
    ]);
  });

  it("truncates fractional or non-finite numbers to a whole point", () => {
    const summary = buildPointsSummary({
      pointsTotal: 4.9,
      helperEarnings: Number.NaN,
      amnestyTotal: 2.2,
      ledger: [{ id: "r1", kind: "work", points: 3.9, cycle: 1.2 }],
    });
    expect(summary.total).toBe(4);
    expect(summary.helperEarnings).toBe(0);
    expect(summary.amnestyTotal).toBe(2);
    expect(summary.ledger[0].points).toBe(3);
    expect(summary.ledger[0].cycle).toBe(1);
  });
});

describe("isForgivenessKind", () => {
  it("marks only amnesty and forgiveness", () => {
    expect(isForgivenessKind("amnesty")).toBe(true);
    expect(isForgivenessKind("forgiveness")).toBe(true);
    expect(isForgivenessKind("work_reversal")).toBe(false);
    expect(isForgivenessKind(null)).toBe(false);
  });
});
