import { describe, it, expect, vi } from "vitest";
import {
  defaultSchedule,
  scheduleLabel,
  legacyToSchedule,
  expandSchedule,
  shouldGenerateOnDate,
  getEffectiveDays,
  todayIn,
  localDateOf,
  startOfLocalDay,
} from "./schedule";

describe("defaultSchedule", () => {
  it("creates weekly default with Monday", () => {
    const s = defaultSchedule("weekly");
    expect(s.type).toBe("weekly");
    expect(s.daysOfWeek).toEqual([1]);
    expect(s.interval).toBe(1);
  });

  it("creates monthly-day default with 1st", () => {
    const s = defaultSchedule("monthly-day");
    expect(s.type).toBe("monthly-day");
    expect(s.monthDays).toEqual([1]);
  });

  it("creates monthly-week-pattern default with 1st Monday", () => {
    const s = defaultSchedule("monthly-week-pattern");
    expect(s.type).toBe("monthly-week-pattern");
    expect(s.weekOfMonth).toBe(1);
    expect(s.dayOfWeek).toBe(1);
  });
});

describe("scheduleLabel", () => {
  it("labels weekly schedule", () => {
    const s = defaultSchedule("weekly");
    expect(scheduleLabel(s)).toContain("Mon");
  });

  it("labels multi-day weekly", () => {
    const label = scheduleLabel({ type: "weekly", daysOfWeek: [1, 3, 5], interval: 1 });
    expect(label).toContain("Mon");
    expect(label).toContain("Wed");
    expect(label).toContain("Fri");
  });

  it("labels biweekly", () => {
    const label = scheduleLabel({ type: "weekly", daysOfWeek: [1], interval: 2 });
    expect(label).toContain("2 weeks");
  });

  it("labels monthly-day", () => {
    const label = scheduleLabel({ type: "monthly-day", monthDays: [1, 15], interval: 1 });
    expect(label).toContain("1st");
    expect(label).toContain("15th");
  });

  it("labels monthly-week-pattern", () => {
    const label = scheduleLabel({ type: "monthly-week-pattern", weekOfMonth: 2, dayOfWeek: 1, interval: 1 });
    expect(label).toContain("2nd");
    expect(label).toContain("Mon");
  });

  it("returns empty string for null", () => {
    expect(scheduleLabel(null as any)).toBe("");
  });
});

describe("legacyToSchedule", () => {
  it("converts weekly to schedule", () => {
    const s = legacyToSchedule("weekly", 1);
    expect(s?.type).toBe("weekly");
    expect(s?.interval).toBe(1);
  });

  it("converts biweekly to biweekly interval", () => {
    const s = legacyToSchedule("biweekly", 1);
    expect(s?.type).toBe("weekly");
    expect(s?.interval).toBe(2);
  });

  it("converts monthly to monthly-day", () => {
    const s = legacyToSchedule("monthly", 2);
    expect(s?.type).toBe("monthly-day");
    expect(s?.interval).toBe(2);
  });

  it("returns null for unknown frequency", () => {
    expect(legacyToSchedule("unknown", 1)).toBeNull();
  });
});

describe("expandSchedule - weekly", () => {
  // Local-date constructors: the runner's timezone must not shift the dates.
  const jan = (day: number) => new Date(2024, 0, day);

  it("expands a single day of week to every matching date", () => {
    const dates = expandSchedule({ type: "weekly", daysOfWeek: [1], interval: 1 }, jan(1), jan(31));
    expect(dates.map((d) => d.date.getDate())).toEqual([1, 8, 15, 22, 29]);
    expect(dates.every((d) => d.date.getDay() === 1)).toBe(true);
  });

  it("expands every selected day of week, not just the first", () => {
    const dates = expandSchedule({ type: "weekly", daysOfWeek: [1, 3, 5], interval: 1 }, jan(1), jan(31));
    // Jan 2024: 5 Mondays + 5 Wednesdays + 4 Fridays
    expect(dates).toHaveLength(14);
    expect(dates.slice(0, 3).map((d) => d.date.getDate())).toEqual([1, 3, 5]);
    expect(dates[dates.length - 1].date.getDate()).toBe(31);
    expect(dates.every((d) => [1, 3, 5].includes(d.date.getDay()))).toBe(true);
  });

  it("respects interval of 2 weeks", () => {
    const dates = expandSchedule({ type: "weekly", daysOfWeek: [1], interval: 2 }, jan(1), jan(31));
    expect(dates.map((d) => d.date.getDate())).toEqual([1, 15, 29]);
  });
});

describe("expandSchedule - monthly-day", () => {
  it("expands single day of month", () => {
    const dates = expandSchedule(
      { type: "monthly-day", monthDays: [1], interval: 1 },
      new Date("2024-01-01"),
      new Date("2024-03-31"),
    );
    expect(dates.length).toBe(3); // Jan 1, Feb 1, Mar 1
    dates.forEach((d) => {
      expect(d.date.getDate()).toBe(1);
    });
  });

  it("expands multiple days of month", () => {
    const dates = expandSchedule(
      { type: "monthly-day", monthDays: [1, 15], interval: 1 },
      new Date("2024-01-01"),
      new Date("2024-01-31"),
    );
    expect(dates.length).toBe(2);
  });

  it("respects month interval", () => {
    const dates = expandSchedule(
      { type: "monthly-day", monthDays: [1], interval: 2 },
      new Date("2024-01-01"),
      new Date("2024-06-30"),
    );
    // Should generate for Jan, Mar, May (every other month)
    expect(dates.length).toBe(3);
  });
});

describe("expandSchedule - monthly-week-pattern", () => {
  it("expands to correct dates", () => {
    const dates = expandSchedule(
      { type: "monthly-week-pattern", weekOfMonth: 1, dayOfWeek: 1, interval: 1 },
      new Date("2024-01-01"),
      new Date("2024-03-31"),
    );
    // Each month should have exactly one date
    expect(dates.length).toBe(3);
    dates.forEach((d) => {
      expect(d.date.getDay()).toBe(1); // Monday
    });
  });

  it("handles last week pattern", () => {
    const dates = expandSchedule(
      { type: "monthly-week-pattern", weekOfMonth: 5, dayOfWeek: 5, interval: 1 },
      new Date("2024-01-01"),
      new Date("2024-01-31"),
    );
    // Last Friday of January 2024 is Jan 26
    expect(dates).toHaveLength(1);
    expect(dates[0].date.getDate()).toBe(26);
  });
});

describe("shouldGenerateOnDate", () => {
  it("matches weekly schedule on correct day", () => {
    const schedule = { type: "weekly" as const, daysOfWeek: [1], interval: 1 };
    // Jan 1, 2024 is Monday (use local date constructor to avoid timezone issues)
    expect(shouldGenerateOnDate(schedule, new Date(2024, 0, 1))).toBe(true);
    // Jan 2, 2024 is Tuesday
    expect(shouldGenerateOnDate(schedule, new Date(2024, 0, 2))).toBe(false);
  });

  it("matches monthly-day schedule on correct day", () => {
    const schedule = { type: "monthly-day" as const, monthDays: [1], interval: 1 };
    expect(shouldGenerateOnDate(schedule, new Date(2024, 0, 1))).toBe(true);
    expect(shouldGenerateOnDate(schedule, new Date(2024, 0, 15))).toBe(false);
  });

  it("returns false for null schedule", () => {
    expect(shouldGenerateOnDate(null, new Date())).toBe(false);
  });
});

describe("getEffectiveDays", () => {
  it("returns 7 for weekly with interval 1", () => {
    expect(getEffectiveDays({ type: "weekly" as const, daysOfWeek: [1], interval: 1 })).toBe(7);
  });

  it("returns 14 for biweekly", () => {
    expect(getEffectiveDays({ type: "weekly" as const, daysOfWeek: [1], interval: 2 })).toBe(14);
  });

  it("returns 30 for monthly", () => {
    expect(getEffectiveDays({ type: "monthly-day" as const, monthDays: [1], interval: 1 })).toBe(30);
  });

  it("returns 60 for bimonthly", () => {
    expect(getEffectiveDays({ type: "monthly-day" as const, monthDays: [1], interval: 2 })).toBe(60);
  });

  it("returns 7 for null schedule", () => {
    expect(getEffectiveDays(null)).toBe(7);
  });
});

// ─── The day boundary (§3) ───────────────────────────────────────────

describe("todayIn / localDateOf", () => {
  const NY = "America/New_York";

  it("reads the day off the household's wall clock, not the server's", () => {
    // 2026-11-30T02:00Z is still the 29th in New York (21:00 EST).
    expect(localDateOf(new Date("2026-11-30T02:00:00.000Z"), NY)).toBe("2026-11-29");
    expect(localDateOf(new Date("2026-11-30T05:00:00.000Z"), NY)).toBe("2026-11-30");
    // ...and the same instant is already the 30th in Tokyo.
    expect(localDateOf(new Date("2026-11-30T02:00:00.000Z"), "Asia/Tokyo")).toBe("2026-11-30");
  });

  it("defaults to now", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-30T02:00:00.000Z"));
      expect(todayIn(NY)).toBe("2026-11-29");
      expect(todayIn(NY, new Date("2026-11-30T05:00:00.000Z"))).toBe("2026-11-30");
    } finally {
      vi.useRealTimers();
    }
  });

  it("crosses spring forward (2 March-time days are 23 hours apart)", () => {
    // DST starts 2026-03-08 at 02:00 EST.
    expect(todayIn(NY, new Date("2026-03-08T04:59:00.000Z"))).toBe("2026-03-07");
    expect(todayIn(NY, new Date("2026-03-08T05:00:00.000Z"))).toBe("2026-03-08");
    // 06:59Z would be 01:59 EST; 07:00Z is 03:00 EDT — same local day either way.
    expect(todayIn(NY, new Date("2026-03-08T06:59:00.000Z"))).toBe("2026-03-08");
    expect(todayIn(NY, new Date("2026-03-08T07:00:00.000Z"))).toBe("2026-03-08");
    expect(todayIn(NY, new Date("2026-03-09T03:59:00.000Z"))).toBe("2026-03-08");
    expect(todayIn(NY, new Date("2026-03-09T04:00:00.000Z"))).toBe("2026-03-09");
  });

  it("crosses fall back (2 November-time days are 25 hours apart)", () => {
    // DST ends 2026-11-01 at 02:00 EDT, which is 01:00 EST.
    expect(todayIn(NY, new Date("2026-11-01T03:59:00.000Z"))).toBe("2026-10-31");
    expect(todayIn(NY, new Date("2026-11-01T04:00:00.000Z"))).toBe("2026-11-01");
    // 05:59Z is 01:59 EDT, 06:00Z is 01:00 EST — the repeated hour stays one day.
    expect(todayIn(NY, new Date("2026-11-01T05:59:00.000Z"))).toBe("2026-11-01");
    expect(todayIn(NY, new Date("2026-11-01T06:00:00.000Z"))).toBe("2026-11-01");
    expect(todayIn(NY, new Date("2026-11-02T04:59:00.000Z"))).toBe("2026-11-01");
    expect(todayIn(NY, new Date("2026-11-02T05:00:00.000Z"))).toBe("2026-11-02");
  });

  it("falls back to UTC for an unknown timezone instead of throwing", () => {
    expect(todayIn("Not/AZone", new Date("2026-11-30T02:00:00.000Z"))).toBe("2026-11-30");
  });
});

describe("startOfLocalDay", () => {
  const NY = "America/New_York";
  const hours = (from: Date, to: Date) => (to.getTime() - from.getTime()) / (60 * 60 * 1000);

  it("returns the instant the local day begins", () => {
    expect(startOfLocalDay("2026-11-30", NY).toISOString()).toBe("2026-11-30T05:00:00.000Z");
    expect(startOfLocalDay("2026-11-30", "UTC").toISOString()).toBe("2026-11-30T00:00:00.000Z");
    expect(startOfLocalDay("2026-11-30", "Asia/Tokyo").toISOString()).toBe("2026-11-29T15:00:00.000Z");
  });

  it("spring-forward day is 23 hours, not 24", () => {
    const day = startOfLocalDay("2026-03-08", NY);
    expect(day.toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(hours(day, startOfLocalDay("2026-03-09", NY))).toBe(23);
  });

  it("fall-back day is 25 hours, not 24", () => {
    const day = startOfLocalDay("2026-11-01", NY);
    expect(day.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(hours(day, startOfLocalDay("2026-11-02", NY))).toBe(25);
  });

  it("round-trips with localDateOf", () => {
    for (const key of ["2026-03-08", "2026-11-01", "2026-02-28", "2026-12-31"]) {
      expect(localDateOf(startOfLocalDay(key, NY), NY)).toBe(key);
    }
  });

  it("rejects a malformed day key", () => {
    expect(() => startOfLocalDay("2026-11-30T00:00:00Z", NY)).toThrow(/invalid local date/);
  });
});
