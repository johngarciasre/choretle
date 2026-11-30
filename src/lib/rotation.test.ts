import { describe, it, expect } from "vitest";
import {
  getRotationForDate,
  calculateRotationAssignment,
  getRotationSchedule,
  canSwapRotations,
  swapRotations,
  getUpcomingAssignments,
  rotationIndexFor,
  holdsForOf,
  activeRotations,
  upcomingOccurrenceDates,
  detectFixedWeekdays,
  describeWeekdayPattern,
} from "@/lib/rotation";

// ─── Builders ────────────────────────────────────────────────────────
//
// Rotation is occurrence-anchored (D16): the third argument to
// `getRotationForDate` is a count of the slate's already-generated occurrences,
// never a date. Every case below therefore counts occurrences.

function cast(userIds: string[], opts: { holdsFor?: number; slateId?: string } = {}) {
  const slateId = opts.slateId ?? "slate-1";
  return userIds.map((userId, order) => ({
    id: `r-${userId}`,
    slateId,
    userId,
    order,
    holdsFor: opts.holdsFor ?? 1,
    isActive: true,
  }));
}

/** Who owns each of `count` consecutive occurrences, starting from `prior`. */
function sequence(userIds: string[], count: number, opts: { holdsFor?: number; prior?: number } = {}) {
  const rotations = cast(userIds, { holdsFor: opts.holdsFor });
  const prior = opts.prior ?? 0;
  return Array.from({ length: count }, (_, i) => getRotationForDate(rotations, "slate-1", prior + i));
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

/** The dates a slate with this cadence would generate, walked from a Monday. */
function occurrencesFor(
  schedule: { daysOfWeek: number[]; interval?: number } | null,
  weeks: number,
  from = new Date(2024, 0, 1), // Monday 2024-01-01
) {
  return upcomingOccurrenceDates(
    schedule
      ? { schedule: JSON.stringify({ type: "weekly", interval: 1, ...schedule }) }
      : { frequency: "daily", interval: 1 },
    from,
    weeks,
  );
}

describe("getRotationForDate", () => {
  it("returns null when no rotations exist", () => {
    expect(getRotationForDate([], "slate-1", 0)).toBeNull();
  });

  it("filters inactive rotations", () => {
    const rotations = [
      { id: "r1", slateId: "slate-1", userId: "user-1", order: 0, holdsFor: 1, isActive: false },
    ];
    expect(getRotationForDate(rotations, "slate-1", 0)).toBeNull();
  });

  it("returns the first active rotation when only one exists", () => {
    expect(sequence(["user-1"], 3)).toEqual(["user-1", "user-1", "user-1"]);
  });

  it("returns null when slateId does not match", () => {
    const rotations = [
      { id: "r1", slateId: "slate-2", userId: "user-1", order: 0, holdsFor: 1, isActive: true },
    ];
    expect(getRotationForDate(rotations, "slate-1", 0)).toBeNull();
  });

  it("ignores createdAt entirely — the counter is occurrences, not a start date", () => {
    const rotations = [
      { id: "r1", slateId: "slate-1", userId: "user-a", order: 0, holdsFor: 1, isActive: true, createdAt: "not-a-date" },
      { id: "r2", slateId: "slate-1", userId: "user-b", order: 1, holdsFor: 1, isActive: true, createdAt: "2024-01-01T00:00:00.000Z" },
    ];
    expect(getRotationForDate(rotations, "slate-1", 0)).toBe("user-a");
    expect(getRotationForDate(rotations, "slate-1", 1)).toBe("user-b");
    expect(getRotationForDate(rotations, "slate-1", 2)).toBe("user-a");
  });
});

describe("occurrence counter", () => {
  it("two people alternate A/B/A/B", () => {
    expect(sequence(["A", "B"], 6)).toEqual(["A", "B", "A", "B", "A", "B"]);
  });

  it("three people cycle A/B/C/A/B/C", () => {
    expect(sequence(["A", "B", "C"], 7)).toEqual(["A", "B", "C", "A", "B", "C", "A"]);
  });

  it("holdsFor = 2 keeps each person for two consecutive occurrences", () => {
    expect(sequence(["A", "B"], 8, { holdsFor: 2 })).toEqual([
      "A", "A", "B", "B", "A", "A", "B", "B",
    ]);
  });

  it("holdsFor = 3 keeps each person for three, then advances", () => {
    expect(sequence(["A", "B"], 7, { holdsFor: 3 })).toEqual([
      "A", "A", "A", "B", "B", "B", "A",
    ]);
  });

  it("starts from the prior occurrence count, so a slate mid-cycle stays in phase", () => {
    expect(sequence(["A", "B", "C"], 3, { prior: 4 })).toEqual(["B", "C", "A"]);
  });

  it("a third person no longer collides: six Tue/Fri occurrences are six distinct turns", () => {
    // The old date-anchored counter gave 3 people the same person on both the
    // Tuesday and the Friday of a week. Occurrences are counted, not days.
    const occurrences = occurrencesFor({ daysOfWeek: [2, 5] }, 3);
    const schedule = getRotationSchedule(cast(["A", "B", "C"]), "slate-1", occurrences);

    expect(schedule.slice(0, 6).map((s) => s.userId)).toEqual(["A", "B", "C", "A", "B", "C"]);
    expect(new Set(schedule.slice(0, 6).map((s) => s.userId)).size).toBe(3);
  });

  it("two people on a Tue/Fri slate keep the same weekday across weeks", () => {
    const occurrences = occurrencesFor({ daysOfWeek: [2, 5] }, 3);
    const schedule = getRotationSchedule(cast(["A", "B"]), "slate-1", occurrences);

    const tuesdays = schedule.filter((s) => s.date.getDay() === 2).map((s) => s.userId);
    const fridays = schedule.filter((s) => s.date.getDay() === 5).map((s) => s.userId);
    expect(new Set(tuesdays)).toEqual(new Set(["A"]));
    expect(new Set(fridays)).toEqual(new Set(["B"]));
  });

  it("a weekly slate still rotates every week at holdsFor = 1 (the migration translation)", () => {
    // P0 renamed interval_days to holds_for and set every row to 1. Read as
    // occurrences, 1 means "next person, every time" — a weekly slate rotates
    // weekly, and never hands one person seven weeks.
    const occurrences = occurrencesFor(null, 4, new Date(2024, 0, 1)); // daily cadence, but...
    const weekly = occurrences.filter((_, i) => i % 7 === 0).slice(0, 4); // ...one occurrence per week
    const schedule = getRotationSchedule(cast(["A", "B"]), "slate-1", weekly);
    expect(schedule.map((s) => s.userId)).toEqual(["A", "B", "A", "B"]);
  });

  it("rotationIndexFor is defensive about a degenerate cast", () => {
    expect(rotationIndexFor(5, 1, 0)).toBe(-1);
    expect(rotationIndexFor(5, 0, 2)).toBe(1); // holdsFor < 1 is treated as 1
    expect(rotationIndexFor(-3, 1, 2)).toBe(0);
  });

  it("holdsForOf defaults to 1 and normalises junk", () => {
    expect(holdsForOf([])).toBe(1);
    expect(holdsForOf(cast(["A"], { holdsFor: 4 }))).toBe(4);
    expect(holdsForOf([{ id: "r", slateId: "s", order: 0, isActive: true, holdsFor: 0 }])).toBe(1);
  });

  it("activeRotations filters by slate and active flag, in order", () => {
    const rotations = [
      { id: "r2", slateId: "slate-1", userId: "B", order: 1, holdsFor: 1, isActive: true },
      { id: "r1", slateId: "slate-1", userId: "A", order: 0, holdsFor: 1, isActive: true },
      { id: "r3", slateId: "slate-1", userId: "C", order: 2, holdsFor: 1, isActive: false },
      { id: "r4", slateId: "slate-2", userId: "D", order: 0, holdsFor: 1, isActive: true },
    ];
    expect(activeRotations(rotations, "slate-1").map((r) => r.userId)).toEqual(["A", "B"]);
  });
});

describe("calculateRotationAssignment", () => {
  it("returns empty map when no slate tasks provided", () => {
    expect(calculateRotationAssignment([], [], 0).size).toBe(0);
  });

  it("returns empty map when no rotations provided", () => {
    const tasks = [{ id: "t1", slateId: "slate-1" }];
    expect(calculateRotationAssignment(tasks, [], 0).size).toBe(0);
  });

  it("assigns all slate tasks to the rotated user", () => {
    const tasks = [{ id: "t1", slateId: "slate-1" }, { id: "t2", slateId: "slate-1" }];
    const result = calculateRotationAssignment(tasks, cast(["user-1"]), 0);

    expect(result.has("user-1")).toBe(true);
    expect(result.get("user-1")).toContain("t1");
    expect(result.get("user-1")).toContain("t2");
  });

  it("assigns to a different person on the next occurrence", () => {
    const tasks = [{ id: "t1", slateId: "slate-1" }];
    const rotations = cast(["user-1", "user-2"]);

    expect(calculateRotationAssignment(tasks, rotations, 0).get("user-1")).toContain("t1");
    expect(calculateRotationAssignment(tasks, rotations, 1).get("user-2")).toContain("t1");
  });

  it("handles multiple slateIds in rotation", () => {
    const rotations = [
      { id: "r1", slateId: "slate-1", userId: "u1", order: 0, holdsFor: 1, isActive: true },
      { id: "r2", slateId: "slate-2", userId: "u2", order: 0, holdsFor: 1, isActive: true },
    ];
    const tasks = [
      { id: "t1", slateId: "slate-1" },
      { id: "t2", slateId: "slate-2" },
    ];
    const result = calculateRotationAssignment(tasks, rotations, 0);

    expect(result.size).toBe(2);
    expect(result.get("u1")).toContain("t1");
    expect(result.get("u2")).toContain("t2");
  });
});

describe("getRotationSchedule", () => {
  it("returns an empty array when no rotations exist", () => {
    expect(getRotationSchedule([], "slate-1", [new Date(2024, 0, 1)])).toEqual([]);
  });

  it("returns one entry per occurrence, with the dates it was given", () => {
    const occurrences = occurrencesFor({ daysOfWeek: [2, 5] }, 1); // Tue, Fri
    const schedule = getRotationSchedule(cast(["A", "B"]), "slate-1", occurrences);

    expect(schedule).toHaveLength(2);
    expect(schedule.map((s) => s.date.getDay())).toEqual([2, 5]);
    expect(schedule.map((s) => s.userId)).toEqual(["A", "B"]);
  });

  it("projects forward from a prior occurrence count", () => {
    const occurrences = occurrencesFor({ daysOfWeek: WEEKDAYS }, 1); // 8 days
    const schedule = getRotationSchedule(cast(["A", "B"]), "slate-1", occurrences, 1);
    expect(schedule.map((s) => s.userId)).toEqual(["B", "A", "B", "A", "B", "A", "B", "A"]);
  });
});

describe("detectFixedWeekdays", () => {
  const cases: Array<{ name: string; people: number; days: number[]; fixed: boolean }> = [
    { name: "1 person, daily", people: 1, days: WEEKDAYS, fixed: true },
    { name: "2 people, Tue/Fri", people: 2, days: [2, 5], fixed: true },
    { name: "4 people, Tue/Fri (shared weekdays)", people: 4, days: [2, 5], fixed: true },
    { name: "2 people, 4x/week", people: 2, days: [1, 2, 3, 4], fixed: true },
    { name: "7 people, daily", people: 7, days: WEEKDAYS, fixed: true },
    { name: "3 people, Tue/Fri", people: 3, days: [2, 5], fixed: false },
    { name: "6 people, 4x/week", people: 6, days: [1, 2, 3, 4], fixed: false },
  ];

  for (const { name, people, days, fixed } of cases) {
    it(`${name} → ${fixed ? "fixed" : "rotating"}`, () => {
      const users = Array.from({ length: people }, (_, i) => `u${i}`);
      const occurrences = occurrencesFor({ daysOfWeek: days }, 8);
      const detection = detectFixedWeekdays(cast(users), "slate-1", occurrences);

      expect(detection).not.toBeNull();
      expect(detection!.fixed).toBe(fixed);
    });
  }

  it("seven people on a daily slate each own exactly one weekday", () => {
    const users = ["u0", "u1", "u2", "u3", "u4", "u5", "u6"];
    const occurrences = occurrencesFor({ daysOfWeek: WEEKDAYS }, 8);
    const detection = detectFixedWeekdays(cast(users), "slate-1", occurrences)!;

    expect(detection.fixed).toBe(true);
    for (const user of users) {
      const weekdays = detection.pattern.filter((p) => p.userId === user).map((p) => p.weekday);
      expect(weekdays).toHaveLength(1);
    }
    // Every weekday is covered exactly once, so no day is left unowned.
    expect(new Set(detection.pattern.map((p) => p.weekday)).size).toBe(7);
  });

  it("returns null for a slate with zero rotation rows (the open grab pool)", () => {
    const occurrences = occurrencesFor({ daysOfWeek: [2, 5] }, 2);
    expect(detectFixedWeekdays([], "slate-1", occurrences)).toBeNull();
  });

  it("flips a fixed projection to rotating when one occurrence is missed", () => {
    const users = ["A", "B"];
    const steady = occurrencesFor({ daysOfWeek: [2, 5] }, 2);
    expect(detectFixedWeekdays(cast(users), "slate-1", steady)!.fixed).toBe(true);

    // Drop one Friday: the counter shifts for everything after it, and A ends
    // up on a different weekday in different weeks. The icon must change state
    // rather than claim a pattern the generator will not produce.
    const skipped = steady.filter((_, i) => i !== 1);
    expect(detectFixedWeekdays(cast(users), "slate-1", skipped)!.fixed).toBe(false);
  });

  it("holdsFor > 1 is detected by projection, not by the N/K formula", () => {
    // 2 people on Tue/Fri at holdsFor 2 is still fixed (each keeps two
    // occurrences, i.e. one full week, then swaps), but the divisibility
    // shortcut would have to be re-derived to say so.
    const occurrences = occurrencesFor({ daysOfWeek: [2, 5] }, 8);
    const detection = detectFixedWeekdays(cast(["A", "B"], { holdsFor: 2 }), "slate-1", occurrences)!;
    expect(detection.fixed).toBe(true);
    // A owns the first week outright, B the second.
    expect(detection.pattern.filter((p) => p.weekday === 2).map((p) => p.userId)).toContain("A");
  });
});

describe("describeWeekdayPattern", () => {
  const names: Record<string, string> = { A: "Alex", B: "Bea", C: "Cass", D: "Dev" };
  const nameOf = (id: string) => names[id] ?? id;

  it("names exclusive ownership per weekday", () => {
    const occurrences = occurrencesFor({ daysOfWeek: [2, 5] }, 2);
    const detection = detectFixedWeekdays(cast(["A", "B"]), "slate-1", occurrences)!;
    const sentence = describeWeekdayPattern(detection.pattern, nameOf);

    expect(sentence).toBe("Alex does every Tuesday; Bea does every Friday.");
  });

  it("distinguishes shared weekdays from exclusive ownership", () => {
    const occurrences = occurrencesFor({ daysOfWeek: [2, 5] }, 8);
    const detection = detectFixedWeekdays(cast(["A", "B", "C", "D"]), "slate-1", occurrences)!;
    const sentence = describeWeekdayPattern(detection.pattern, nameOf);

    expect(detection.fixed).toBe(true);
    expect(sentence).toBe("Alex and Cass alternate Tuesdays; Bea and Dev alternate Fridays.");
  });

  it("falls back to a neutral name for an unknown user", () => {
    expect(describeWeekdayPattern([{ weekday: 1, userId: "ghost" }], () => "")).toBe(
      "Someone does every Monday.",
    );
  });

  it("returns an empty string for an empty pattern", () => {
    expect(describeWeekdayPattern([], nameOf)).toBe("");
  });
});

describe("canSwapRotations", () => {
  it("returns true when both rotations exist and are on the same slate", () => {
    const rotations = cast(["user-a", "user-b"]);
    expect(canSwapRotations(rotations, "slate-1", "r-user-a", "r-user-b")).toBe(true);
  });

  it("returns false when rotation IDs don't exist", () => {
    const rotations = cast(["user-a", "user-b"]);
    expect(canSwapRotations(rotations, "slate-1", "r99", "r88")).toBe(false);
  });

  it("returns false when trying to swap with yourself", () => {
    expect(canSwapRotations(cast(["user-a"]), "slate-1", "r-user-a", "r-user-a")).toBe(false);
  });

  it("returns true when rotations have different holdsFor", () => {
    const rotations = [
      { id: "r1", slateId: "slate-1", userId: "user-a", order: 0, holdsFor: 1, isActive: true },
      { id: "r2", slateId: "slate-1", userId: "user-b", order: 1, holdsFor: 2, isActive: true },
    ];
    expect(canSwapRotations(rotations, "slate-1", "r1", "r2")).toBe(true);
  });
});

describe("swapRotations", () => {
  it("swaps the order values of two rotations", () => {
    const swapped = swapRotations(cast(["user-a", "user-b"]), "slate-1", "r-user-a", "r-user-b");

    expect(swapped[0].order).toBe(1);
    expect(swapped[1].order).toBe(0);
  });

  it("does not modify rotations when IDs don't exist", () => {
    const swapped = swapRotations(cast(["user-a", "user-b"]), "slate-1", "r99", "r88");

    expect(swapped[0].order).toBe(0);
    expect(swapped[1].order).toBe(1);
  });

  it("preserves other rotation entries when swapping", () => {
    const rotations = [
      ...cast(["user-a", "user-b"]),
      { id: "r3", slateId: "slate-2", userId: "user-c", order: 0, holdsFor: 1, isActive: true },
    ];
    const swapped = swapRotations(rotations, "slate-1", "r-user-a", "r-user-b");

    expect(swapped[2].order).toBe(0);
    expect(swapped[2].userId).toBe("user-c");
  });
});

describe("getUpcomingAssignments", () => {
  it("returns one assignment per occurrence, flagged as a forecast", () => {
    const occurrences = occurrencesFor({ daysOfWeek: [2, 5] }, 1);
    const assignments = getUpcomingAssignments(cast(["user-a", "user-b"]), "slate-1", occurrences);

    expect(assignments).toHaveLength(2);
    expect(assignments.map((a) => a.userId)).toEqual(["user-a", "user-b"]);
    expect(assignments.every((a) => typeof a.isCurrent === "boolean")).toBe(true);
  });

  it("returns an empty array when no rotations exist", () => {
    expect(getUpcomingAssignments([], "slate-1", occurrencesFor({ daysOfWeek: [2] }, 1))).toEqual([]);
  });
});
