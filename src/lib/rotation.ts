// ─── Pure Functions: Rotation Assignment ──────────────────────────────
//
// Rotation is occurrence-anchored (D16): the counter advances once per
// *generated occurrence* of a slate, not once per calendar day. Counting
// calendar days gives three people on a Tue/Fri slate the same person on both
// days, every week, forever — the modulo just happens to work out for two and
// four members. Counting occurrences makes the pattern a function of headcount
// and cadence: two people on Tue/Fri settle into fixed weekdays, seven people
// on a daily slate each own one.
//
// This module is pure and DB-free on purpose. `slateAutoGen` counts a slate's
// earlier lists and passes the count in; the rotation board and the swap-meet
// preview project forward from the same counter. Previews are **forecasts, not
// commitments**: a skipped generation (outage, edit, deactivated slate) shifts
// every later assignment by one, while history is untouched because assignment
// was written onto the job at generation time.

import { shouldGenerateOnDate, weekIndexOfDate, type Schedule } from "./schedule";
import { getFrequencyDays } from "./points";

export interface Rotation {
  id: string;
  slateId: string;
  userId?: string;
  order: number;
  /** Consecutive occurrences one person keeps (renamed from intervalDays). */
  holdsFor?: number;
  isActive: boolean;
  createdAt?: string | Date;
}

interface SlateTask {
  id: string;
  slateId: string;
}

/** What the projection needs to know about a slate's cadence. */
export interface SlateCadence {
  schedule?: string | null;
  frequency?: string;
  interval?: number;
  /** The legacy cadence aligns on this, exactly as `shouldGenerateList` does. */
  createdAt?: string | Date | null;
}

const DAY_MS = 1000 * 60 * 60 * 24;

export interface WeekdayPatternEntry {
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
  userId: string;
}

export interface FixedWeekdayDetection {
  fixed: boolean;
  pattern: WeekdayPatternEntry[];
}

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/** How far ahead a projection looks. One full cycle of any household-sized cast. */
const PROJECTION_WEEKS = 8;

// ─── The counter ─────────────────────────────────────────────────────

/**
 * The cast: active rotation rows for a slate, in cycle order, **one row per
 * person**.
 *
 * Two rows for the same person are legal in the database (nothing rejects
 * them), but they must not change the cast length: the generator dedupes by
 * user id, and a preview that did not would divide the same occurrence count by
 * a different number and name a different owner. Deduping here means every
 * consumer — generator, board, padlock — divides by the same cast.
 */
export function activeRotations(rotations: Rotation[], slateId: string): Rotation[] {
  const seen = new Set<string>();
  return rotations
    .filter((r) => r.slateId === slateId && r.isActive)
    .sort((a, b) => a.order - b.order)
    .filter((r) => {
      const key = r.userId || r.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * Consecutive occurrences one person keeps. The rotation cycle is shared, so
 * the first row's value is the slate's value (the UI's per-row control writes
 * the same number for everyone).
 */
export function holdsForOf(cast: Rotation[]): number {
  const holds = cast[0]?.holdsFor;
  return Number.isFinite(holds) && (holds as number) >= 1 ? Math.floor(holds as number) : 1;
}

/**
 * Who is next, from a count of the slate's already-generated occurrences.
 *
 *   index = floor(priorGeneratedOccurrences / holdsFor) % cast.length
 *
 * `holdsFor = 2` means each person keeps two consecutive occurrences before the
 * counter advances. The count is derived from the slate's earlier lists, never
 * stored, so nothing can drift out of sync with them.
 */
export function rotationIndexFor(
  priorOccurrences: number,
  holdsFor: number,
  castLength: number,
): number {
  if (!Number.isFinite(castLength) || castLength <= 0) return -1;
  const holds = Number.isFinite(holdsFor) && holdsFor >= 1 ? Math.floor(holdsFor) : 1;
  const prior = Number.isFinite(priorOccurrences) && priorOccurrences > 0
    ? Math.floor(priorOccurrences)
    : 0;
  return Math.floor(prior / holds) % castLength;
}

/**
 * The person who owns the slate's next occurrence.
 *
 * The name predates the occurrence counter: the third argument is a count of
 * prior generated occurrences, not a date. Passing a number where the old code
 * took a `Date` is deliberate — date anchoring was the bug.
 */
export function getRotationForDate(
  rotations: Rotation[],
  slateId: string,
  priorOccurrences: number,
): string | null {
  const cast = activeRotations(rotations, slateId);
  if (cast.length === 0) return null;

  const index = rotationIndexFor(priorOccurrences, holdsForOf(cast), cast.length);
  return cast[index]?.userId || null;
}

/**
 * Calculate all assignments for a slate on its next occurrence.
 * Returns a map of userId -> [taskIds] where each user gets their rotation-based tasks.
 */
export function calculateRotationAssignment(
  slateTasks: SlateTask[],
  rotations: Rotation[],
  priorOccurrences: number,
): Map<string, string[]> {
  // Build slateId -> task lookup
  const slateTaskMap = new Map<string, SlateTask[]>();
  for (const st of slateTasks) {
    if (!slateTaskMap.has(st.slateId)) {
      slateTaskMap.set(st.slateId, []);
    }
    slateTaskMap.get(st.slateId)!.push(st);
  }

  // Collect unique slateIds from rotations
  const slateIds = [...new Set(rotations.map((r) => r.slateId))];

  // userId -> [taskIds]
  const assignment: Map<string, string[]> = new Map();

  for (const slateId of slateIds) {
    const tasksForSlate = slateTaskMap.get(slateId) || [];
    if (tasksForSlate.length === 0) continue;

    const userId = getRotationForDate(rotations, slateId, priorOccurrences);
    if (!userId) continue;

    if (!assignment.has(userId)) {
      assignment.set(userId, []);
    }

    for (const task of tasksForSlate) {
      assignment.get(userId)!.push(task.id);
    }
  }

  return assignment;
}

// ─── Forecasts ───────────────────────────────────────────────────────

/**
 * The days a slate is due on, walking forward from `from` for at most `weeks`
 * weeks. The slate's own `schedule` wins; `frequency`/`interval` is the legacy
 * fallback for slates created before the schedule editor existed.
 *
 * Pure and client-safe: the rotation board uses it to project.
 */
export function upcomingOccurrenceDates(
  cadence: SlateCadence,
  from: Date = new Date(),
  weeks: number = PROJECTION_WEEKS,
): Date[] {
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const horizon = Math.max(1, Math.min(weeks, PROJECTION_WEEKS)) * 7;

  const schedule = parseSchedule(cadence.schedule);
  if (schedule) {
    const dates: Date[] = [];
    const cursor = new Date(start);
    for (let offset = 0; offset <= horizon; offset += 1) {
      if (shouldGenerateOnDate(schedule, cursor)) dates.push(new Date(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    return dates;
  }

  // Legacy cadence: the generator aligns on `createdAt` (`shouldGenerateList`),
  // so project with that same rule — otherwise the first forecast occurrence is
  // a day the slate never generates on, and the padlock describes a pattern that
  // will not happen. Rows arrive raw from the DB, hence the snake_case fallback.
  const period = Math.max(1, getFrequencyDays(cadence.frequency || "weekly", cadence.interval || 1));
  const createdAt = cadence.createdAt ?? (cadence as any).created_at ?? null;
  const createdDay = createdAt ? localDayNumberOf(new Date(createdAt)) : null;

  const dates: Date[] = [];
  for (let offset = 0; offset <= horizon; offset += 1) {
    const date = new Date(start);
    date.setDate(date.getDate() + offset);
    if (createdDay === null) {
      // No anchor to align on: fall back to "every `period` days from here".
      if (offset % period === 0) dates.push(date);
      continue;
    }
    const diffDays = localDayNumberOf(date) - createdDay;
    if (diffDays >= 0 && diffDays % period === 0) dates.push(date);
  }
  return dates;
}

/** Whole days since the epoch, from a Date's **local** calendar fields. */
function localDayNumberOf(date: Date): number {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

function parseSchedule(raw: string | null | undefined): Schedule | null {
  if (!raw) return null;
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === "object" ? (parsed as Schedule) : null;
  } catch {
    return null;
  }
}

/**
 * Forecast who owns each of the given occurrences, starting from
 * `priorOccurrences` — the number of occurrences already generated.
 *
 * A forecast, not a commitment: it assumes every occurrence in the list will
 * generate a list.
 */
export function getRotationSchedule(
  rotations: Rotation[],
  slateId: string,
  occurrences: Date[],
  priorOccurrences: number = 0,
): Array<{ date: Date; userId: string }> {
  if (activeRotations(rotations, slateId).length === 0) return [];

  const schedule: Array<{ date: Date; userId: string }> = [];
  occurrences.forEach((date, index) => {
    const userId = getRotationForDate(rotations, slateId, priorOccurrences + index);
    if (userId) schedule.push({ date: new Date(date), userId });
  });
  return schedule;
}

/**
 * Like `getRotationSchedule`, but marks the occurrence that falls on today.
 * A forecast, not a commitment.
 */
export function getUpcomingAssignments(
  rotations: Rotation[],
  slateId: string,
  occurrences: Date[],
  priorOccurrences: number = 0,
): Array<{ date: Date; userId: string; isCurrent: boolean }> {
  const today = new Date();

  return getRotationSchedule(rotations, slateId, occurrences, priorOccurrences).map(
    ({ date, userId }) => ({
      date,
      userId,
      isCurrent:
        date.getFullYear() === today.getFullYear() &&
        date.getMonth() === today.getMonth() &&
        date.getDate() === today.getDate(),
    }),
  );
}

// ─── Fixed-weekday detection ─────────────────────────────────────────

/**
 * Does the weekday pattern stay put, or do people move between days?
 *
 * Detection **runs the projection** instead of the `N`-divides-`K` formula:
 * `holds_for > 1` changes the arithmetic, and a skipped occurrence shifts the
 * counter, so the formula would sometimes claim a lock that the generator does
 * not honour. A lock that lies is worse than no icon.
 *
 * Fixed means: every person works the same weekdays in each week they appear.
 * So A is always Tuesday (two people on Tue/Fri), or A and C alternate Tuesdays
 * while nobody ever moves to Friday (four people on Tue/Fri) — both locked,
 * both described differently by `describeWeekdayPattern`. Three people on
 * Tue/Fri is not fixed: A works Tuesday one week and Friday the next.
 *
 * Returns `null` when there is no cast to describe — a slate with zero rotation
 * rows is the open grab pool and a padlock would be a lie.
 */
export function detectFixedWeekdays(
  rotations: Rotation[],
  slateId: string,
  occurrences: Date[],
  priorOccurrences: number = 0,
): FixedWeekdayDetection | null {
  if (activeRotations(rotations, slateId).length === 0) return null;

  const projection = getRotationSchedule(rotations, slateId, occurrences, priorOccurrences);
  if (projection.length === 0) return null;

  const firstWeek = weekIndexOfDate(projection[0].date);

  // userId -> week -> the set of weekdays they worked that week
  const perUser = new Map<string, Map<number, Set<number>>>();
  const ownersByWeekday = new Map<number, string[]>();

  for (const { date, userId } of projection) {
    const week = weekIndexOfDate(date) - firstWeek;
    if (week >= PROJECTION_WEEKS) continue;
    const weekday = date.getDay();

    if (!perUser.has(userId)) perUser.set(userId, new Map());
    const weeks = perUser.get(userId)!;
    if (!weeks.has(week)) weeks.set(week, new Set());
    weeks.get(week)!.add(weekday);

    if (!ownersByWeekday.has(weekday)) ownersByWeekday.set(weekday, []);
    const owners = ownersByWeekday.get(weekday)!;
    if (!owners.includes(userId)) owners.push(userId);
  }

  let fixed = true;
  for (const weeks of perUser.values()) {
    const signatures = new Set(
      [...weeks.values()].map((days) => [...days].sort((a, b) => a - b).join(",")),
    );
    if (signatures.size > 1) {
      fixed = false;
      break;
    }
  }

  const pattern: WeekdayPatternEntry[] = [...ownersByWeekday.entries()]
    .sort((a, b) => a[0] - b[0])
    .flatMap(([weekday, userIds]) => userIds.map((userId) => ({ weekday, userId })));

  return { fixed, pattern };
}

/**
 * One sentence naming the pattern, because "locked" covers both exclusive and
 * shared ownership and an icon alone reads as the exclusive case.
 *
 *   "Alex does every Tuesday; Bea does every Friday."
 *   "Alex and Cass alternate Tuesdays; ..."
 */
export function describeWeekdayPattern(
  pattern: WeekdayPatternEntry[],
  nameOf: (userId: string) => string,
): string {
  const byWeekday = new Map<number, string[]>();
  for (const entry of pattern) {
    if (!byWeekday.has(entry.weekday)) byWeekday.set(entry.weekday, []);
    const names = byWeekday.get(entry.weekday)!;
    const name = nameOf(entry.userId) || "Someone";
    if (!names.includes(name)) names.push(name);
  }
  if (byWeekday.size === 0) return "";

  return [...byWeekday.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([weekday, names]) => {
      const day = WEEKDAY_NAMES[weekday] || "day";
      if (names.length === 1) return `${names[0]} does every ${day}`;
      const last = names[names.length - 1];
      const head = names.slice(0, -1).join(", ");
      return `${head} and ${last} alternate ${day}s`;
    })
    .join("; ")
    .concat(".");
}

// ─── Swapping ────────────────────────────────────────────────────────

/**
 * Swap two rotation entries between users on the same slate.
 * Returns true if the swap was valid, false otherwise.
 */
export function canSwapRotations(
  rotations: Rotation[],
  slateId: string,
  rotationId1: string,
  rotationId2: string,
): boolean {
  const active = activeRotations(rotations, slateId);
  const swap1 = active.find((r) => r.id === rotationId1);
  const swap2 = active.find((r) => r.id === rotationId2);

  if (!swap1 || !swap2) return false;
  if (swap1.userId === swap2.userId) return false; // Can't swap with yourself
  if (swap1.holdsFor !== swap2.holdsFor) return true; // Different holds allowed
  return true;
}

/**
 * Swap two rotation entries and return the updated rotations array.
 *
 * The counter is unaffected by a swap — it swaps `order`, so the cast order
 * changes and the same occurrence count now lands on the other person.
 */
export function swapRotations(
  rotations: Rotation[],
  slateId: string,
  rotationId1: string,
  rotationId2: string,
): Rotation[] {
  const active = activeRotations(rotations, slateId);
  const swap1Index = active.findIndex((r) => r.id === rotationId1);
  const swap2Index = active.findIndex((r) => r.id === rotationId2);

  if (swap1Index < 0 || swap2Index < 0) return rotations;

  // Swap the order values
  const tempOrder = active[swap1Index].order;
  active[swap1Index].order = active[swap2Index].order;
  active[swap2Index].order = tempOrder;

  // Merge changes back into the original array
  return rotations.map((r) => {
    if (r.id === rotationId1 || r.id === rotationId2) {
      return { ...r, order: active.find((a) => a.id === r.id)?.order ?? r.order };
    }
    return r;
  });
}
