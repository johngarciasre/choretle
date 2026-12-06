/**
 * P0 of the seasons plan: pure window math.
 *
 * Every key is built from an explicit fixed instant or from the day-key
 * helpers; the machine clock is never consulted. The window is inclusive, so a
 * 1-week season from a Monday ends on the Sunday (`length * 7 - 1` days later).
 */
import { describe, it, expect } from "vitest";
import { addDaysToLocalDate, localDateOf, startOfLocalDay, todayIn } from "@/lib/schedule";
import { seasonWindow } from "./seasons";

const LA = "America/Los_Angeles";
const TOKYO = "Asia/Tokyo";
const UTC = "UTC";

describe("seasonWindow", () => {
  it("builds a 1-week inclusive window", () => {
    const startKey = todayIn(UTC, new Date("2026-12-01T12:00:00.000Z"));
    expect(startKey).toBe("2026-12-01");

    expect(seasonWindow(startKey, 1, UTC)).toEqual({
      starts_on: "2026-12-01",
      ends_on: "2026-12-07",
    });
  });

  it("builds a 2-week inclusive window", () => {
    const startKey = todayIn(UTC, new Date("2026-12-01T12:00:00.000Z"));
    expect(seasonWindow(startKey, 2, UTC)).toEqual({
      starts_on: "2026-12-01",
      ends_on: "2026-12-14",
    });
  });

  it("crosses spring forward without dropping or guessing a day", () => {
    // DST starts 2026-03-08 at 02:00 in Los Angeles.
    const startKey = todayIn(LA, new Date("2026-03-02T20:00:00.000Z"));
    expect(startKey).toBe("2026-03-02");

    const window = seasonWindow(startKey, 1, LA);
    expect(window).toEqual({ starts_on: "2026-03-02", ends_on: "2026-03-08" });
    // Inclusive: six day-key hops from the start land on the end.
    expect(addDaysToLocalDate(window.starts_on, 6)).toBe(window.ends_on);
    // Materialised at local midnight exactly, despite the 23-hour day.
    expect(localDateOf(startOfLocalDay(window.starts_on, LA), LA)).toBe(window.starts_on);
    expect(localDateOf(startOfLocalDay(window.ends_on, LA), LA)).toBe(window.ends_on);
  });

  it("works in Asia/Tokyo and UTC", () => {
    const tokyoStart = todayIn(TOKYO, new Date("2026-11-30T16:00:00.000Z"));
    expect(tokyoStart).toBe("2026-12-01");
    expect(seasonWindow(tokyoStart, 2, TOKYO)).toEqual({
      starts_on: "2026-12-01",
      ends_on: "2026-12-14",
    });

    const utcStart = todayIn(UTC, new Date("2026-11-30T16:00:00.000Z"));
    expect(utcStart).toBe("2026-11-30");
    expect(seasonWindow(utcStart, 2, UTC)).toEqual({
      starts_on: "2026-11-30",
      ends_on: "2026-12-13",
    });
  });

  it("includes a leap day", () => {
    const startKey = todayIn(UTC, new Date("2028-02-26T12:00:00.000Z"));
    expect(startKey).toBe("2028-02-26");
    expect(seasonWindow(startKey, 1, UTC)).toEqual({
      starts_on: "2028-02-26",
      ends_on: "2028-03-03",
    });
    expect(seasonWindow("2028-02-26", 2, UTC).ends_on).toBe("2028-03-10");
  });

  it("rejects a non-positive or non-integer length", () => {
    for (const length of [0, -1, 1.5, NaN]) {
      expect(() => seasonWindow("2026-01-01", length, UTC)).toThrow(RangeError);
    }
  });

  it("rejects a malformed key and an unknown zone", () => {
    expect(() => seasonWindow("2026-1-1", 1, UTC)).toThrow();
    expect(() => seasonWindow("2026-01-01", 1, "Not/AZone")).toThrow();
  });
});
