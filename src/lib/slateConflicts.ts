/**
 * Same-day duplicate chores: warn, never dedupe (D24).
 *
 * The same task can legitimately land in two slates that both fire on one day —
 * "wipe counters" in the morning slate and again in the evening slate is a real
 * household. So both jobs generate, and the leader is told before a helper
 * discovers the same chore twice.
 *
 * Membership alone is silent: a task in a daily slate and a weekly slate is
 * normal until the weekly slate's day actually arrives. The check therefore
 * evaluates the edited slate's **next occurrence**, and reuses the generator's
 * own functions (`resolveSlateTaskSet`, `shouldGenerateOnDate` through
 * `shouldGenerateList`, `tasksForDay`) so the warning cannot disagree with what
 * generation will actually do.
 *
 * The converge key cannot catch this — two slates mean two `slate_tasks` rows
 * for the same `task_id` — so this is detection, not prevention.
 */
import { getDb } from "@/db";
import { getSlateById, getSlatesByHousehold, resolveSlateTaskSet } from "@/lib/db/service";
import { shouldGenerateList } from "@/lib/points";
import { addDaysToLocalDate, calendarDateOf } from "@/lib/schedule";
import { tasksForDay } from "@/lib/slateAutoGen";

export interface SlateTaskConflict {
  taskId: string;
  taskName: string;
  /** The other slates that will create their own copy of this task that day. */
  slateNames: string[];
  /** Set when a tag is what pulled the task in — the duplicate nobody authored. */
  viaTag?: string;
}

/** How far ahead to look for the edited slate's next occurrence. */
const OCCURRENCE_HORIZON_DAYS = 400;

/** A slate row as the scheduler sees it: camelCase, and `schedule` as text. */
function normaliseSlate(row: any) {
  return {
    ...row,
    isActive: Boolean(row.is_active ?? row.isActive),
    createdAt: row.created_at || row.createdAt,
    frequency: row.frequency,
    interval: row.interval,
    schedule: row.schedule,
  };
}

/**
 * The first day at or after `fromDay` on which this slate generates, or null
 * when it never does within the horizon (inactive, or a schedule that matches
 * nothing).
 */
export function nextOccurrenceOn(
  slate: { isActive: boolean; createdAt?: string | Date; frequency?: string; interval?: number; schedule?: string | null },
  fromDay: string,
): string | null {
  for (let offset = 0; offset <= OCCURRENCE_HORIZON_DAYS; offset += 1) {
    const day = addDaysToLocalDate(fromDay, offset);
    if (shouldGenerateList(slate as any, day)) return day;
  }
  return null;
}

/** Tags on `slateId` that pull `taskId` in automatically. */
async function tagNamesIncludingTask(slateId: string, taskId: string): Promise<string[]> {
  const rows = (await getDb()
    .prepare(
      `SELECT t.name FROM tags t
         JOIN slate_tags st ON st.tag_id = t.id
         JOIN task_tags tt ON tt.tag_id = t.id
        WHERE st.slate_id = ? AND tt.task_id = ?
        ORDER BY t.name`,
    )
    .all(slateId, taskId)) as any[];
  return rows.map((row) => row.name);
}

/**
 * Every task of `slateId` that another active slate would also create on the
 * edited slate's next occurrence.
 *
 * @param todayKey the household's current local day, `YYYY-MM-DD`. The check is
 *   made against the edited slate's next occurrence at or after it, not against
 *   today: editing a Tuesday slate on Monday has to warn about Tuesday.
 *
 * Returns the day it checked as well, because the warning copy names it.
 */
export async function detectSlateTaskConflicts(
  householdId: string,
  slateId: string,
  todayKey: string,
): Promise<{ day: string | null; conflicts: SlateTaskConflict[] }> {
  const editedRow = await getSlateById(slateId);
  if (!editedRow) return { day: null, conflicts: [] };

  const edited = normaliseSlate(editedRow);
  const day = nextOccurrenceOn(edited, todayKey);
  if (!day) return { day: null, conflicts: [] };

  const dayFields = calendarDateOf(day);
  const mine = tasksForDay(await resolveSlateTaskSet(slateId), dayFields);
  if (mine.length === 0) return { day, conflicts: [] };

  const others = (await getSlatesByHousehold(householdId))
    .filter((row: any) => row.id !== slateId)
    .map(normaliseSlate)
    // The generator's own predicate: a slate only collides if it would also
    // create a list for that day.
    .filter((slate: any) => shouldGenerateList(slate, day));

  const conflicts: SlateTaskConflict[] = [];

  for (const task of mine) {
    const slateNames: string[] = [];
    const duplicateSlateIds: string[] = [];

    for (const other of others as any[]) {
      const theirs = tasksForDay(await resolveSlateTaskSet(other.id), dayFields);
      const match = theirs.find((t: any) => t.taskId === task.taskId);
      if (!match) continue;
      slateNames.push(other.name);
      duplicateSlateIds.push(other.id);
    }

    if (slateNames.length === 0) continue;

    // A tag is the interesting case: nobody authored that duplicate. Ask the
    // slates' actual tag configuration rather than `isExplicit`: resolving a
    // tag-matched task materialises a `slate_tasks` row (so `jobs.slate_task_id`
    // can always be joined), and every later call sees that row as explicit.
    // The tag itself is still on `slate_tags`, and that is the durable answer.
    let viaTag: string | undefined;
    for (const source of [...duplicateSlateIds, slateId]) {
      const names = await tagNamesIncludingTask(source, task.taskId);
      if (names.length > 0) {
        viaTag = names[0];
        break;
      }
    }

    conflicts.push({
      taskId: task.taskId,
      taskName: task.taskName || "Untitled task",
      slateNames,
      ...(viaTag ? { viaTag } : {}),
    });
  }

  return { day, conflicts };
}
