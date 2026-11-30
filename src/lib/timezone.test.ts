/**
 * The contract between a day key and the process timezone.
 *
 * This suite exists because "which day is it" bugs are invisible on a UTC host.
 * `shouldGenerateOnDate` reads `getDay()`/`getDate()`, i.e. **process-local**
 * fields, so handing it the day's UTC midnight answers a question about the
 * previous day anywhere west of UTC. The suite is pinned to a western zone in
 * `vitest.config.ts`; the `test:tz:*` scripts re-run it in others.
 *
 * Nothing here should depend on which zone is pinned — the assertions are either
 * zone-independent (`calendarDateOf`) or explicitly skipped when the pinned zone
 * makes them meaningless.
 */
import { describe, it, expect } from "vitest";
import {
  addDaysToLocalDate,
  calendarDateOf,
  localDateOf,
  startOfLocalDay,
  todayIn,
} from "./schedule";

/** Minutes east of UTC for an instant, e.g. -480 for PST. */
function offsetMinutes(instant: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  const truncated = Math.floor(instant.getTime() / 60000) * 60000;
  return Math.round((asUtc - truncated) / 60000);
}

describe("the suite runs in a pinned timezone", () => {
  it("pins a zone, and the default pin is the direction that hides day-key bugs", () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(process.env.TZ).toBeTruthy();
    expect(zone).toBe(process.env.TZ);

    // `test:tz:utc` and the other scripts override the pin on purpose. Only the
    // default is required to be western — that is the direction where feeding
    // the day's UTC midnight to a process-local `getDay()` silently answers
    // about the previous day, so it is the direction the gate must exercise.
    if (process.env.TZ_PIN === "default") {
      expect(zone).not.toBe("UTC");
      expect(offsetMinutes(new Date())).toBeLessThan(0);
    }
  });
});

describe("calendarDateOf", () => {
  it("carries the key's weekday, whatever the host timezone", () => {
    // 2026-12-01 is a Tuesday in every zone. Both sides of this are local, so
    // the assertion is zone-independent — it is the shape schedule predicates
    // must receive.
    expect(calendarDateOf("2026-12-01").getDay()).toBe(2);
    expect(calendarDateOf("2026-12-04").getDay()).toBe(5);
    expect(calendarDateOf("2026-12-06").getDay()).toBe(0);
    expect(calendarDateOf("2026-01-01").getDate()).toBe(1);
  });

  it("is not the same instant as the day's UTC midnight west of UTC", () => {
    // The distinction the whole suite depends on. Skipped in zones where the
    // two coincide, since then there is nothing to distinguish.
    const utcMidnight = new Date("2026-12-01T00:00:00.000Z");
    if (offsetMinutes(utcMidnight) >= 0) return;
    expect(utcMidnight.getDay()).not.toBe(calendarDateOf("2026-12-01").getDay());
  });
});

describe("day keys and instants round-trip", () => {
  it("startOfLocalDay/localeDateOf is identity for a zone", () => {
    for (const zone of ["UTC", "America/New_York", "Asia/Tokyo", "Europe/London"]) {
      for (const key of ["2026-03-08", "2026-11-01", "2026-12-31", "2026-01-01"]) {
        expect(localDateOf(startOfLocalDay(key, zone), zone)).toBe(key);
      }
    }
  });

  it("addDaysToLocalDate is calendar arithmetic, not +24h", () => {
    // 2026-03-08 is a 23-hour day in New York and 2026-11-01 a 25-hour one.
    expect(addDaysToLocalDate("2026-03-07", 1)).toBe("2026-03-08");
    expect(addDaysToLocalDate("2026-11-01", 1)).toBe("2026-11-02");
    expect(addDaysToLocalDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToLocalDate("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("todayIn agrees with localDateOf for the same instant", () => {
    const instant = new Date("2026-12-01T03:30:00.000Z");
    for (const zone of ["UTC", "America/New_York", "Asia/Tokyo"]) {
      expect(todayIn(zone, instant)).toBe(localDateOf(instant, zone));
    }
  });
});
