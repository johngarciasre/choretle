// ─── Pure Functions: Point Calculation & Slate Generation ─────────────

import { shouldGenerateOnDate } from "./schedule";

interface Subtask {
  completedAt?: string | Date | null;
  pointsAwarded?: number;
  points?: number;
}

interface JobLike {
  points?: number;
}

interface Slate {
  id?: string;
  isActive: boolean;
  createdAt?: string | Date;
  frequency?: string;
  interval?: number;
  schedule?: string | null;
}

/**
 * Calculate points to award when a job is completed.
 * Starts with job.points, adds/subtracts for subtask completions.
 */
export function calculatePoints(job: JobLike, subtasks?: Subtask[]): number {
  let total = job?.points || 0;

  if (subtasks && subtasks.length > 0) {
    for (const subtask of subtasks) {
      if (subtask.completedAt) {
        total += subtask.pointsAwarded || subtask.points || 0;
      }
    }
  }

  return total;
}

/**
 * Calculate the effective interval in days from a slate's frequency + interval.
 * daily=1, weekly=7, biweekly=14, monthly=30
 */
export function getFrequencyDays(frequency: string, interval: number): number {
  const baseMap: Record<string, number> = {
    daily: 1,
    weekly: 7,
    biweekly: 14,
    monthly: 30,
  };

  const base = baseMap[frequency] || 7; // default to weekly
  return base * interval;
}

const DAY_MS = 1000 * 60 * 60 * 24;

/** Whole days between two `YYYY-MM-DD` keys. Calendar arithmetic, never +24h. */
function dayNumber(localDate: string): number {
  return Math.floor(Date.parse(`${localDate}T00:00:00.000Z`) / DAY_MS);
}

/**
 * A schedule is evaluated by weekday and month day, so it only needs a Date
 * whose calendar fields are the key's calendar fields. Local midnight does that
 * whatever timezone the process runs in.
 */
function localDateAsDate(localDate: string): Date {
  return new Date(`${localDate}T00:00:00`);
}

/**
 * Check if a slate should generate a list for a given local day.
 *
 * @param localDate the household's day, `YYYY-MM-DD` (see `todayIn`)
 *
 * A slate generates when (day - createdAt).days % frequencyDays === 0.
 */
export function shouldGenerateList(slate: Slate, localDate: string): boolean {
  if (!slate.isActive) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate || "")) return false;

  if (!slate.createdAt) return true; // No creation date — assume eligible
  const raw = typeof slate.createdAt === "string" ? slate.createdAt : String(slate.createdAt);
  // Postgres timestamps arrive space-separated without a zone; JS would read
  // that as local time, so normalize to ISO with an explicit Z.
  const iso = raw.indexOf("T") === -1 && raw.indexOf("Z") === -1
    ? raw.replace(" ", "T") + "Z"
    : raw;
  const created = new Date(iso);
  if (isNaN(created.getTime())) return false;

  // `created_at` is stamped in UTC, so its day key is read in UTC. Only the
  // target day is a household-local key, which is what the tick passes in.
  const createdDay = created.toISOString().slice(0, 10);
  const diffDays = dayNumber(localDate) - dayNumber(createdDay);

  if (diffDays < 0) return false;

  // If slate has a schedule field, use the new shouldGenerateOnDate logic
  if (slate.schedule) {
    try {
      const schedule = JSON.parse(slate.schedule);
      return shouldGenerateOnDate(schedule, localDateAsDate(localDate));
    } catch {
      // Fall through to legacy logic
    }
  }

  const frequencyDays = getFrequencyDays(slate.frequency || "weekly", slate.interval || 1);

  return diffDays % frequencyDays === 0;
}

/**
 * Filter slates that need to generate lists for a given local day.
 */
export function findActiveSlatesForDate(slates: Slate[], localDate: string): Slate[] {
  return slates.filter((slate) => shouldGenerateList(slate, localDate));
}
