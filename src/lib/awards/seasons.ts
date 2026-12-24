/**
 * Season window math (seasons & awards plan S2).
 *
 * A season runs exactly `lengthWeeks` weeks from the day it starts and both
 * ends are **inclusive** day keys: a 1-week season starting Monday ends the
 * following Sunday (`length * 7 - 1` days later). There is no calendar
 * alignment — season 010's backfill and season 1 both start on the enable date.
 *
 * Pure: the machine clock is never read. `startOfLocalDay` is materialised only
 * to validate the key (and the zone) before the day-key arithmetic, which does
 * not need a timezone.
 */
import { addDaysToLocalDate, startOfLocalDay } from "@/lib/schedule";

export interface SeasonWindow {
  starts_on: string;
  ends_on: string;
}

export function seasonWindow(startKey: string, lengthWeeks: number, tz: string): SeasonWindow {
  if (!Number.isInteger(lengthWeeks) || lengthWeeks < 1) {
    throw new RangeError("lengthWeeks must be a positive integer");
  }

  // `startOfLocalDay` validates the malformed day key. It falls back to UTC for
  // an unknown zone (a bad household setting must not 500), so validate the
  // zone explicitly here where a wrong caller is a programming error.
  startOfLocalDay(startKey, tz);
  new Intl.DateTimeFormat("en-US", { timeZone: tz });

  return {
    starts_on: startKey,
    ends_on: addDaysToLocalDate(startKey, lengthWeeks * 7 - 1),
  };
}
