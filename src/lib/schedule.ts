// ─── Flexible Schedule Engine for Tasks & Slates ──────────────────────

/**
 * Days of week: 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat
 */
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface Schedule {
  type: "weekly" | "monthly-day" | "monthly-week-pattern";
  daysOfWeek?: number[]; // for weekly
  interval?: number; // every N periods (weeks or months)
  monthDays?: number[]; // for monthly-day: [1, 15]
  weekOfMonth?: number; // for monthly-week-pattern: 1-4, 5=last
  dayOfWeek?: number; // for monthly-week-pattern: 0-6
}

export interface ScheduleDate {
  date: Date;
  dayLabel: string;
}

// ─── The day boundary ────────────────────────────────────────────────
//
// A day key is a string, `YYYY-MM-DD`, in some timezone's wall clock. Never a
// `Date` cast to a date: that silently uses whatever timezone the session
// happens to be in, which is how `start_date::date` and the UTC-based unique
// index on lists could disagree and turn into a 500 for any household that is
// not on UTC.
//
// No `+ 24h` arithmetic anywhere near the boundary either — two days a year are
// 23 and 25 hours long.

const FALLBACK_TIMEZONE = "UTC";

const PART_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function partFormatter(timezone: string): Intl.DateTimeFormat {
  const cached = PART_FORMATTERS.get(timezone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  PART_FORMATTERS.set(timezone, formatter);
  return formatter;
}

/** Intl throws on an unknown timezone; a bad household setting must not 500. */
function normalizeTimezone(timezone: string | null | undefined): string {
  const candidate = (timezone || "").trim() || FALLBACK_TIMEZONE;
  try {
    partFormatter(candidate);
    return candidate;
  } catch {
    return FALLBACK_TIMEZONE;
  }
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** What the wall clock in `timezone` reads at `instant`. */
function wallClockOf(instant: Date, timezone: string): WallClock {
  const parts = partFormatter(normalizeTimezone(timezone)).formatToParts(instant);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? NaN);
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function parseLocalDate(localDate: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate || "");
  if (!match) throw new Error(`invalid local date key: ${JSON.stringify(localDate)}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** The calendar day an instant falls on, in `timezone`, as `YYYY-MM-DD`. */
export function localDateOf(instant: Date, timezone: string): string {
  const clock = wallClockOf(instant, timezone);
  return `${String(clock.year).padStart(4, "0")}-${pad(clock.month)}-${pad(clock.day)}`;
}

/** The household's current day. The only source of "today" in the app. */
export function todayIn(timezone: string, now: Date = new Date()): string {
  return localDateOf(now, timezone);
}

/**
 * The instant at which `localDate` begins in `timezone`.
 *
 * Solves for the wall clock instead of adding hours, so the spring-forward and
 * fall-back days come out at the right length. A zone whose DST transition
 * lands exactly on midnight has no 00:00 that day; the closest valid instant is
 * returned.
 */
export function startOfLocalDay(localDate: string, timezone: string): Date {
  const [year, month, day] = parseLocalDate(localDate);
  const target = Date.UTC(year, month - 1, day, 0, 0, 0, 0);

  let guess = target;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const clock = wallClockOf(new Date(guess), timezone);
    const asUtc = Date.UTC(clock.year, clock.month - 1, clock.day, clock.hour, clock.minute, clock.second);
    const delta = target - asUtc;
    if (delta === 0) break;
    guess += delta;
  }
  return new Date(guess);
}

// ─── Week numbering ──────────────────────────────────────────────────

const DAY_MS = 1000 * 60 * 60 * 24;

/**
 * Which Monday-to-Sunday week a calendar date falls in, counted from a fixed
 * epoch (the Monday of the week that starts 1969-12-29).
 *
 * "Every N weeks" is measured from here, never from Jan 1 of the year in
 * question: resetting the counter every January makes `interval > 1` skip or
 * repeat a week at the year boundary, and `Math.round(ms / week)` is not even
 * aligned to a week edge. The date's own calendar fields are used, so this
 * agrees with the weekday maths everywhere else in this file.
 */
export function weekIndexOfDate(date: Date): number {
  const dayNumber = Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS,
  );
  // 1970-01-01 is a Thursday; +3 moves the week boundary to Monday.
  return Math.floor((dayNumber + 3) / 7);
}

/**
 * Add whole days to a day key.
 *
 * Key arithmetic, not instant arithmetic: a `YYYY-MM-DD` key names a calendar
 * day in some wall clock, and adding a day to it never crosses a DST gap the
 * way `+ 24h` on an instant does. The household's timezone is not needed here.
 */
export function addDaysToLocalDate(localDate: string, days: number): string {
  const [year, month, day] = parseLocalDate(localDate);
  return new Date(Date.UTC(year, month - 1, day) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * A `Date` whose **calendar fields** are the day key's, at local midnight.
 *
 * This is what schedule predicates must be given: they read `getDay()` and
 * `getDate()`, which are process-local fields. Handing them the day's UTC
 * midnight instead makes Tuesday look like Monday on any host west of UTC, and
 * the bug is invisible on a UTC host.
 */
export function calendarDateOf(localDate: string): Date {
  const [year, month, day] = parseLocalDate(localDate);
  return new Date(year, month - 1, day);
}

// ─── Defaults & Helpers ──────────────────────────────────────────────

export function defaultSchedule(type: Schedule["type"] = "weekly"): Schedule {
  switch (type) {
    case "monthly-day":
      return { type: "monthly-day", monthDays: [1], interval: 1 };
    case "monthly-week-pattern":
      return { type: "monthly-week-pattern", weekOfMonth: 1, dayOfWeek: 1, interval: 1 };
    default:
      return { type: "weekly", daysOfWeek: [1], interval: 1 };
  }
}

export function scheduleLabel(s: Schedule): string {
  if (!s) return "";
  switch (s.type) {
    case "weekly": {
      const days = s.daysOfWeek || [1];
      if (days.length === 7) {
        const interval = s.interval || 1;
        return `Every day${interval > 1 ? ` every ${interval} weeks` : ""}`;
      }
      const dayNames = days.map((d) => DAY_NAMES[d]).join(", ");
      const interval = s.interval || 1;
      return `Every ${interval} week${interval > 1 ? "s" : ""} — ${dayNames}`;
    }
    case "monthly-day": {
      const days = (s.monthDays || [1]).map((d) => `${d}${ordinalSuffix(d)}`).join(", ");
      const interval = s.interval || 1;
      return `Every ${interval} month${interval > 1 ? "s" : ""} — ${days}`;
    }
    case "monthly-week-pattern": {
      const weekLabel = `${s.weekOfMonth || 1}${ordinalSuffix(s.weekOfMonth || 1)}`;
      const dayName = DAY_NAMES[s.dayOfWeek ?? 1];
      const interval = s.interval || 1;
      return `Every ${interval} month${interval > 1 ? "s" : ""} — ${weekLabel} ${dayName}`;
    }
  }
}

function ordinalSuffix(n: number): string {
  const suffixes = ["th", "st", "nd", "rd"];
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return "th";
  return suffixes[n % 10] || "th";
}

// ─── Legacy → Schedule conversion ────────────────────────────────────

/**
 * Convert legacy frequency + interval into a schedule object.
 */
export function legacyToSchedule(
  frequency: string,
  interval: number,
): Schedule | null {
  if (!frequency) return null;
  switch (frequency) {
    case "daily":
      return { type: "weekly", daysOfWeek: [1], interval };
    case "weekly":
      return { type: "weekly", daysOfWeek: [1], interval };
    case "biweekly":
      return { type: "weekly", daysOfWeek: [1], interval: 2 * (interval || 1) };
    case "monthly":
      return { type: "monthly-day", monthDays: [1], interval };
    default:
      return null;
  }
}

// ─── Date Expansion ──────────────────────────────────────────────────

/**
 * Expand a schedule into concrete dates between start and end.
 * Returns an array of { date, dayLabel } sorted chronologically.
 */
export function expandSchedule(
  schedule: Schedule | null | undefined,
  startDate: Date,
  endDate: Date,
): ScheduleDate[] {
  if (!schedule) return [];

  const results: ScheduleDate[] = [];
  // Bounds are normalised to their own local day. This function expands to
  // *days*, and its candidates are local midnights, so comparing them against
  // arbitrary instants silently drops the first occurrence whenever the start
  // instant is later than local midnight — invisible west of UTC, one date short
  // east of it.
  const start = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
  const end = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());

  switch (schedule.type) {
    case "weekly": {
      const days = schedule.daysOfWeek || [1];
      // Walk one day at a time so every selected weekday is honoured and the
      // interval check matches shouldGenerateOnDate.
      const cursor = new Date(start);
      while (cursor <= end) {
        if (days.includes(cursor.getDay()) && shouldGenerateOnDate(schedule, cursor)) {
          results.push({ date: new Date(cursor), dayLabel: DAY_NAMES[cursor.getDay()] });
        }
        cursor.setDate(cursor.getDate() + 1);
      }
      break;
    }

    case "monthly-day": {
      const days = schedule.monthDays || [1];
      const interval = schedule.interval || 1;
      let year = start.getFullYear();
      let month = start.getMonth();

      while (true) {
        const cursor = new Date(year, month, 1);
        if (cursor > end) break;

        for (const day of days) {
          const d = new Date(year, month, day);
          if (d >= start && d <= end) {
            results.push({ date: d, dayLabel: `${day}${ordinalSuffix(day)}` });
          }
        }

        // Advance by interval months
        month += interval;
        while (month > 11) {
          month -= 12;
          year++;
        }
      }
      break;
    }

    case "monthly-week-pattern": {
      const weekOfMonth = schedule.weekOfMonth || 1;
      const dayOfWeek = schedule.dayOfWeek ?? 1;
      const interval = schedule.interval || 1;
      let year = start.getFullYear();
      let month = start.getMonth();

      while (true) {
        const firstDay = new Date(year, month, 1);
        if (firstDay > end) break;

        const targetWeek = getNthWeekOfMonth(year, month, weekOfMonth, dayOfWeek);
        if (targetWeek) {
          const d = new Date(targetWeek);
          if (d >= start && d <= end) {
            results.push({ date: d, dayLabel: `${DAY_NAMES[dayOfWeek]} (${weekOfMonth}${ordinalSuffix(weekOfMonth).replace(/\d/, "")} week)` });
          }
        }

        month += interval;
        while (month > 11) {
          month -= 12;
          year++;
        }
      }
      break;
    }
  }

  return results.sort((a, b) => a.date.getTime() - b.date.getTime());
}

/**
 * Get the date of the Nth occurrence of dayOfWeek in a month.
 * weekOfMonth: 1-4 for first-fourth, 5 for last.
 */
function getNthWeekOfMonth(
  year: number,
  month: number,
  weekOfMonth: number,
  dayOfWeek: number,
): Date | null {
  const firstDay = new Date(year, month, 1);
  const firstDow = firstDay.getDay();

  if (weekOfMonth >= 1 && weekOfMonth <= 4) {
    // Find the actual date where dayOfWeek falls in this week
    let d = new Date(year, month, 1 + Math.max(0, dayOfWeek - firstDow + (weekOfMonth - 1) * 7));
    if (d.getMonth() === month && d.getDay() === dayOfWeek) return d;
    // Try adjusting
    const startOfTargetWeek = new Date(year, month, 1 + (weekOfMonth - 1) * 7);
    const diff = (dayOfWeek - startOfTargetWeek.getDay() + 7) % 7;
    d = new Date(startOfTargetWeek);
    d.setDate(d.getDate() + diff);
    return d.getMonth() === month ? d : null;
  }

  if (weekOfMonth === 5) {
    // Last occurrence: find the last day of month, then go backwards
    const lastDay = new Date(year, month + 1, 0);
    const d = new Date(lastDay);
    while (d.getDay() !== dayOfWeek) {
      d.setDate(d.getDate() - 1);
    }
    return d;
  }

  return null;
}

// ─── Single-date check ───────────────────────────────────────────────

/**
 * Check if a schedule matches a specific date.
 */
export function shouldGenerateOnDate(schedule: Schedule | null, date: Date): boolean {
  if (!schedule) return false;

  switch (schedule.type) {
    case "weekly": {
      const days = schedule.daysOfWeek || [1];
      const interval = Math.max(1, schedule.interval || 1);
      if (!days.includes(date.getDay())) return false;
      // Interval alignment: the date must fall in a week that is a multiple of
      // `interval` away from the fixed epoch. Consecutive weeks therefore
      // differ by exactly one, including across a year boundary.
      return weekIndexOfDate(date) % interval === 0;
    }

    case "monthly-day": {
      const days = schedule.monthDays || [1];
      if (!days.includes(date.getDate())) return false;
      const interval = schedule.interval || 1;
      const monthDiff = (date.getFullYear() - 2000) * 12 + date.getMonth();
      // Check that the month is aligned with interval starting from Jan 2000
      return monthDiff % interval === 0;
    }

    case "monthly-week-pattern": {
      const weekOfMonth = schedule.weekOfMonth || 1;
      const dayOfWeek = schedule.dayOfWeek ?? 1;
      const d = getNthWeekOfMonth(date.getFullYear(), date.getMonth(), weekOfMonth, dayOfWeek);
      if (!d) return false;
      if (d.getDate() !== date.getDate()) return false;
      const interval = schedule.interval || 1;
      const monthDiff = (date.getFullYear() - 2000) * 12 + date.getMonth();
      return monthDiff % interval === 0;
    }
  }

  return false;
}

// ─── Effective frequency days (for display in UI) ────────────────────

/**
 * Get the effective period span for a schedule. Used for display and legacy compatibility.
 */
export function getEffectiveDays(schedule: Schedule | null): number {
  if (!schedule) return 7;
  switch (schedule.type) {
    case "weekly":
      return 7 * (schedule.interval || 1);
    case "monthly-day":
      return 30 * (schedule.interval || 1);
    case "monthly-week-pattern":
      return 30 * (schedule.interval || 1);
  }
}
