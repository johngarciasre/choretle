import { describe, it, expect } from "vitest";
import {
  calculatePoints,
  getFrequencyDays,
  shouldGenerateList,
  findActiveSlatesForDate,
} from "@/lib/points";

describe("calculatePoints", () => {
  it("returns job points when no subtasks provided", () => {
    const job = { points: 10 };
    expect(calculatePoints(job)).toBe(10);
  });

  it("adds completed subtask points to total", () => {
    const job = { points: 5 };
    const subtasks = [
      { completedAt: new Date(), pointsAwarded: 3 },
      { completedAt: null, pointsAwarded: 2 },
    ];
    expect(calculatePoints(job, subtasks)).toBe(8); // 5 + 3 + 0 (only completed)
  });

  it("returns 0 for job with no points", () => {
    const job = { points: 0 };
    expect(calculatePoints(job)).toBe(0);
  });

  it("handles null/undefined subtasks gracefully", () => {
    expect(calculatePoints({ points: 5 }, undefined)).toBe(5);
    expect(calculatePoints({})).toBe(0);
  });

  it("adds all completed subtask points when all are completed", () => {
    const job = { points: 10 };
    const subtasks = [
      { completedAt: new Date(), pointsAwarded: 3 },
      { completedAt: new Date(), pointsAwarded: 2 },
      { completedAt: new Date(), pointsAwarded: 1 },
    ];
    expect(calculatePoints(job, subtasks)).toBe(16); // 10 + 3 + 2 + 1
  });

  it("skips uncompleted subtasks", () => {
    const job = { points: 10 };
    const subtasks = [
      { completedAt: null, pointsAwarded: 5 },
      { completedAt: new Date(), pointsAwarded: 3 },
    ];
    expect(calculatePoints(job, subtasks)).toBe(13); // 10 + 0 + 3
  });
});

describe("getFrequencyDays", () => {
  it("maps daily to 1 day", () => {
    expect(getFrequencyDays("daily", 1)).toBe(1);
  });

  it("maps weekly to 7 days", () => {
    expect(getFrequencyDays("weekly", 1)).toBe(7);
  });

  it("maps biweekly to 14 days", () => {
    expect(getFrequencyDays("biweekly", 1)).toBe(14);
  });

  it("maps monthly to 30 days", () => {
    expect(getFrequencyDays("monthly", 1)).toBe(30);
  });

  it("multiplies by interval", () => {
    expect(getFrequencyDays("weekly", 2)).toBe(14); // every 2 weeks
    expect(getFrequencyDays("daily", 2)).toBe(2); // every other day
  });

  it("defaults to weekly (7) for unknown frequency", () => {
    expect(getFrequencyDays("unknown", 1)).toBe(7);
  });
});

// Day keys, not instants: every case below is a household-local `YYYY-MM-DD`.
const TODAY = "2026-11-30";

function daysBefore(days: number): string {
  const anchor = Date.parse(`${TODAY}T00:00:00.000Z`);
  return new Date(anchor - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function slateCreatedOn(days: number, extra: Record<string, unknown> = {}) {
  return {
    isActive: true,
    createdAt: `${daysBefore(days)}T14:30:00.000Z`,
    frequency: "weekly",
    interval: 1,
    ...extra,
  };
}

describe("shouldGenerateList", () => {
  it("returns false when slate is inactive", () => {
    expect(shouldGenerateList({ isActive: false, createdAt: new Date(), frequency: "weekly", interval: 1 }, TODAY)).toBe(false);
  });

  it("returns true when days since creation is divisible by frequencyDays (daily)", () => {
    const slate = slateCreatedOn(3, { frequency: "daily" });
    expect(shouldGenerateList(slate, TODAY)).toBe(true);
  });

  it("generates a weekly slate on day 7 — not day 6, not day 8", () => {
    const slate = slateCreatedOn(7, { frequency: "weekly", interval: 1 });
    expect(shouldGenerateList(slate, TODAY)).toBe(true); // day 7
    expect(shouldGenerateList(slate, daysBefore(1))).toBe(false); // day 6
    expect(shouldGenerateList(slate, daysBefore(-1))).toBe(false); // day 8
  });

  it("returns false when days since creation is NOT divisible by frequencyDays", () => {
    const slate = slateCreatedOn(5, { frequency: "weekly" });
    expect(shouldGenerateList(slate, TODAY)).toBe(false);
  });

  it("returns false when the target day is before createdAt", () => {
    const slate = slateCreatedOn(-1, { frequency: "weekly" });
    expect(shouldGenerateList(slate, TODAY)).toBe(false);
  });

  it("handles biweekly frequency (14 days)", () => {
    expect(shouldGenerateList(slateCreatedOn(14, { frequency: "biweekly" }), TODAY)).toBe(true);
    expect(shouldGenerateList(slateCreatedOn(7, { frequency: "biweekly" }), TODAY)).toBe(false);
  });

  it("handles interval multiplier (weekly * 2 = every 14 days)", () => {
    expect(shouldGenerateList(slateCreatedOn(14, { frequency: "weekly", interval: 2 }), TODAY)).toBe(true);
  });

  it("handles missing frequency by defaulting to weekly", () => {
    expect(shouldGenerateList(slateCreatedOn(7, { frequency: undefined }), TODAY)).toBe(true);
  });

  it("evaluates the slate's own schedule against the local day key", () => {
    // 2026-11-30 is a Monday; a Tue/Fri schedule must not fire on it.
    const slate = slateCreatedOn(0, {
      schedule: JSON.stringify({ type: "weekly", daysOfWeek: [2, 5], interval: 1 }),
    });
    expect(shouldGenerateList(slate, "2026-11-30")).toBe(false);
    expect(shouldGenerateList(slate, "2026-12-01")).toBe(true); // Tuesday
    expect(shouldGenerateList(slate, "2026-12-04")).toBe(true); // Friday
  });

  it("rejects a malformed day key instead of guessing", () => {
    expect(shouldGenerateList(slateCreatedOn(0, { frequency: "daily" }), "2026-11-30T00:00:00Z")).toBe(false);
    expect(shouldGenerateList(slateCreatedOn(0, { frequency: "daily" }), "")).toBe(false);
  });
});

describe("findActiveSlatesForDate", () => {
  it("filters out inactive slates", () => {
    const slates = [
      { id: "s1", ...slateCreatedOn(5), isActive: false },
      { id: "s2", ...slateCreatedOn(5), isActive: false },
    ];
    expect(findActiveSlatesForDate(slates, TODAY).length).toBe(0);
  });

  it("returns only slates that need generation", () => {
    const slates = [
      { id: "s1", ...slateCreatedOn(7) },
      { id: "s2", ...slateCreatedOn(5) },
    ];
    const result = findActiveSlatesForDate(slates, TODAY);
    expect(result.length).toBe(1);
    expect(result[0].id).toBe("s1");
  });

  it("returns empty array when all slates are inactive", () => {
    const slates = [{ isActive: false }, { isActive: false }];
    expect(findActiveSlatesForDate(slates, TODAY).length).toBe(0);
  });

  it("handles empty slate array", () => {
    expect(findActiveSlatesForDate([], TODAY).length).toBe(0);
  });
});
