/**
 * Generation converge.
 *
 * Generation only ever inserts what is missing: it never updates or deletes a
 * row a person has touched. Running it twice for the same day is free, which is
 * what lets the tick fire every fifteen minutes and what makes a mid-day edit
 * safe.
 *
 * The list row is the ledger. A tick creates lists and never tops up an existing
 * one — otherwise a deleted chore reappears within fifteen minutes and "delete"
 * stops meaning anything. Reconcile on slate edit (§8) is the one intended
 * top-up and uses the same conflict key.
 */
import { getDb, withTx } from "@/db";
import { countListsBefore, getListBySlateAndExactDate, getHouseholdTimezone, getSlateById, getRotationsBySlate, resolveSlateTaskSet } from "@/lib/db/service";
import { shouldGenerateList } from "./points";
import { calendarDateOf, shouldGenerateOnDate, startOfLocalDay, todayIn } from "./schedule";
import { getRotationForDate } from "./rotation";
import { error as logError, warn as logWarn } from "./logger.server";
import { resolveJobPoints } from "@/lib/points/score";
import { loadPricingContext } from "@/lib/points/pricing";

// ─── Types ──────────────────────────────────────────────────────────

export interface GeneratedJob {
  id: string;
  listId: string;
  slateTaskId: string;
  assignedTo?: string;
  name: string;
  points: number;
  status: string;
  dueDate: Date;
}

export interface SlateDayResult {
  /** Jobs this call actually inserted. */
  created: GeneratedJob[];
  /** Jobs already on the slate's list for that day (0 when the list did not exist). */
  existing: number;
  /** Of `created`, how many are unassigned grab-pool jobs. */
  unassigned: number;
}

/** One job the generator intends to exist. */
export interface PlannedJob {
  slateTaskId: string;
  taskId: string;
  name: string;
  /** Final paid amount after adjustment and boost. */
  points: number;
  /** Pre-boost base snapshot. */
  pointsBase: number;
  /** Per-(slate task, user) adjustment snapshot. */
  pointsAdjustment: number;
  /** Membership boost percentage snapshot. */
  pointsBonusPct: number;
  /** Immutable generator stamp: a user id, or 'pool' for an unassigned job. */
  slot: string;
  assignedTo: string | null;
}

export type PricingFn = (
  slateTaskId: string,
  userId: string | null,
) => { adjustment: number; boostPct: number };


const EMPTY: SlateDayResult = { created: [], existing: 0, unassigned: 0 };

/**
 * A sweep that could not finish every slate.
 *
 * Carries what it *did* create, so a caller that records counts (the tick) can
 * report the work that exists instead of reporting zero for a day that partly
 * succeeded. The HTTP route ignores the payload and returns 500, as it should.
 */
export class GenerationError extends Error {
  constructor(
    message: string,
    readonly created: GeneratedJob[] = [],
    readonly failures: string[] = [],
  ) {
    super(message);
    this.name = "GenerationError";
    if (failures.length === 0) {
      // Keep the message-only form useful on its own.
      this.failures = [message];
    }
  }
}

// ─── Planning ───────────────────────────────────────────────────────

/**
 * Normalize snake_case rows from Postgres into the shape ./rotation expects.
 *
 * Exported because reconcile plans a day with the same three functions
 * generation does (`tasksForDay` → `planSlateJobs`), and a second normaliser is
 * how the board and the planner end up disagreeing about the cast.
 */
export function normalizeRotations(rows: any[], slateId: string) {
  return (rows || []).map((r: any) => ({
    id: r.id,
    slateId: r.slate_id ?? r.slateId ?? slateId,
    userId: r.user_id ?? r.userId,
    order: r.order ?? r["order"] ?? 0,
    holdsFor: r.holds_for ?? r.holdsFor ?? 1,
    isActive: r.is_active === undefined ? r.isActive !== false : Boolean(r.is_active),
    createdAt: r.created_at ?? r.createdAt,
  }));
}

/** The cast, in rotation order, as distinct user ids. Two rows for one person are legal. */
function castOf(rotations: ReturnType<typeof normalizeRotations>): string[] {
  const seen = new Set<string>();
  const cast: string[] = [];
  for (const rotation of [...rotations].sort((a, b) => a.order - b.order)) {
    if (!rotation.isActive || !rotation.userId) continue;
    if (seen.has(rotation.userId)) continue;
    seen.add(rotation.userId);
    cast.push(rotation.userId);
  }
  return cast;
}

/**
 * Distribute the slate's tasks over the people who take part (D19):
 *
 *   rotate — one owner per occurrence, taken from the rotation cast
 *   all    — every cast member gets their own identical copy
 *   pool   — one unassigned job, first to claim it wins
 *
 * `rotate` with no rotation rows behaves as `pool`, which is exactly what the
 * app did before the modes existed, so no slate changed behavior.
 *
 * The owner in `rotate` comes from the occurrence counter (D16): the caller
 * counts the slate's earlier lists and passes the count in, so the assignment
 * is a function of occurrences, not of calendar days.
 */
export function planSlateJobs(
  slate: any,
  slateTasks: any[],
  rotations: ReturnType<typeof normalizeRotations>,
  priorOccurrences: number = 0,
  pricing?: PricingFn,
): PlannedJob[] {
  const mode = slate?.assignment_mode === "all" || slate?.assignment_mode === "pool"
    ? slate.assignment_mode
    : "rotate";
  const cast = castOf(rotations);
  const owner = mode === "rotate" && cast.length > 0
    ? getRotationForDate(rotations, slate.id, priorOccurrences)
    : null;

  const planned: PlannedJob[] = [];
  for (const st of slateTasks) {
    const pointsBase = st.pointsOverride ?? 0;

    const forUser = (userId: string | null): PlannedJob => {
      // A pool job has no person whose adjustment or boost could apply.
      const price = userId && pricing ? pricing(st.slateTaskId, userId) : { adjustment: 0, boostPct: 0 };
      const pointsAdjustment = userId ? price.adjustment : 0;
      const pointsBonusPct = userId ? price.boostPct : 0;
      return {
        slateTaskId: st.slateTaskId,
        taskId: st.taskId,
        name: st.taskName || `Task ${String(st.taskId ?? "").slice(-6)}`,
        points: resolveJobPoints(pointsBase, pointsAdjustment, pointsBonusPct),
        pointsBase,
        pointsAdjustment,
        pointsBonusPct,
        slot: userId ?? "pool",
        assignedTo: userId,
      };
    };

    if (mode === "all" && cast.length > 0) {
      for (const userId of cast) planned.push(forUser(userId));
      continue;
    }
    if (owner) {
      planned.push(forUser(owner));
      continue;
    }
    planned.push(forUser(null));
  }
  return planned;
}

/**
 * Per-task schedules filter a slate's task set for one day.
 *
 * `day` must carry the day key's **calendar fields** (see `calendarDateOf`), not
 * the day's UTC midnight: `shouldGenerateOnDate` reads `getDay()`, which is
 * process-local, so a UTC-midnight instant asks about the wrong weekday on any
 * host west of UTC.
 */
export function tasksForDay(slateTasks: any[], day: Date): any[] {
  return slateTasks.filter((st: any) => {
    if (!st.taskSchedule) return true; // No task schedule — the slate decides
    try {
      return shouldGenerateOnDate(JSON.parse(st.taskSchedule), day);
    } catch {
      return true; // Invalid schedule — fall through to the slate
    }
  });
}

// ─── Converge ───────────────────────────────────────────────────────

/**
 * Create (if needed) the slate's list for one local day and insert every job
 * that is missing from it. Returns what was actually created.
 *
 * @param localDate local day key, `YYYY-MM-DD`
 */
export async function generateForSlateDay(
  slateId: string,
  householdId: string,
  localDate: string,
): Promise<SlateDayResult> {
  // The day key is stored as that day's UTC midnight, so the UTC-based unique
  // index on lists folds to exactly the key the caller passed in. Which key is
  // "today" is the household's timezone's business, not this one's.
  const targetDate = startOfLocalDay(localDate, "UTC");

  // D21: never top up a list that already exists.
  const existingList = await getListBySlateAndExactDate(slateId, localDate);
  if (existingList) {
    const count = await countJobs(existingList.id);
    return { created: [], existing: count, unassigned: 0 };
  }

  const slate = await getSlateById(slateId);
  if (!slate) return EMPTY;

  // A slate is the unit of recurrence (D15): its own `schedule` decides whether
  // this day is an occurrence, falling back to `frequency`/`interval` when it
  // has none. Checked here as well as in the sweep so that every caller —
  // including P5's per-slate catch-up — gets the same answer.
  const due = shouldGenerateList(
    {
      isActive: Boolean(slate.is_active ?? slate.isActive),
      createdAt: slate.created_at ?? slate.createdAt,
      frequency: slate.frequency,
      interval: slate.interval,
      schedule: slate.schedule,
    },
    localDate,
  );
  if (!due) return EMPTY;

  const slateTasks = await resolveSlateTaskSet(slateId);
  if (!slateTasks || slateTasks.length === 0) return EMPTY;

  // Plan the whole set before creating anything: a slate whose every task is
  // filtered out for this day leaves no empty list behind.
  const dueTasks = tasksForDay(slateTasks, calendarDateOf(localDate));
  if (dueTasks.length === 0) return EMPTY;

  const rotations = normalizeRotations(await getRotationsBySlate(slateId), slateId);
  // Occurrence-anchored rotation (D16): the counter is the number of this
  // slate's lists that already exist before this day. Derived from rows, never
  // stored, so it cannot drift away from the lists it counts.
  const priorOccurrences = await countListsBefore(slateId, localDate);
  const pricingContext = await loadPricingContext(
    getDb(),
    householdId,
    dueTasks.map((task: any) => task.slateTaskId),
  );
  const pricing: PricingFn = (slateTaskId, userId) => {
    if (!userId) return { adjustment: 0, boostPct: 0 };
    return {
      adjustment: pricingContext.adjustments.get(`${slateTaskId}:${userId}`) ?? 0,
      boostPct: pricingContext.boostEnabled
        ? pricingContext.boosts.get(userId) ?? 0
        : 0,
    };
  };
  const planned = planSlateJobs(slate, dueTasks, rotations, priorOccurrences, pricing);
  if (planned.length === 0) return EMPTY;

  const created = await withTx(async (db) => {
    const listId = `list-${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const insertedList = await db.prepare(
      `INSERT INTO lists (id, slate_id, household_id, name, start_date, end_date, period, status, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, 'day', 'active', ?)
       ON CONFLICT DO NOTHING
       RETURNING *`,
    ).all(listId, slateId, householdId, `List - ${localDate}`, targetDate.toISOString(), now);

    const listRow = insertedList[0];
    // Another writer created this slate's list for the day first. It owns the
    // jobs; creating a second set here is exactly the duplicate we must avoid.
    if (!listRow) return [] as GeneratedJob[];

    // D14: the replacement is created here, so its predecessors stop being
    // "active" in the same transaction. "Active" then means "current" and
    // nothing else — which is what stops the dashboard and the kiosk reading a
    // month-old list as today's work. Retirement (§7) closes nothing itself:
    // creating a list is the only moment a list can be replaced.
    await db.prepare(
      `UPDATE lists SET status = 'closed'
        WHERE slate_id = ? AND id <> ? AND status = 'active' AND start_date < ?`,
    ).run(slateId, listRow.id, targetDate.toISOString());

    const out: GeneratedJob[] = [];
    for (const plan of planned) {
      const inserted = await db.prepare(
        `INSERT INTO jobs (id, list_id, slate_task_id, assigned_to, name, points,
                           points_base, points_adjustment, points_bonus_pct,
                           status, due_date, generation_slot, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?)
         ON CONFLICT (list_id, slate_task_id, generation_slot) WHERE slate_task_id IS NOT NULL DO NOTHING
         RETURNING *`,
      ).all(
        `job-${crypto.randomUUID()}`,
        listRow.id,
        plan.slateTaskId,
        plan.assignedTo,
        plan.name,
        plan.points,
        plan.pointsBase,
        plan.pointsAdjustment,
        plan.pointsBonusPct,
        targetDate.toISOString(),
        plan.slot,
        now,
        now,
      );
      const job = inserted[0];
      if (!job) continue;

      out.push(toGeneratedJob(job, targetDate));

      // One list_tasks row per slate task, however many people it fanned out to.
      await db.prepare(
        `INSERT INTO list_tasks (id, list_id, slate_task_id, points_override)
         SELECT ?, ?, ?, ? WHERE NOT EXISTS (
           SELECT 1 FROM list_tasks WHERE list_id = ? AND slate_task_id = ?
         )`,
      ).run(`ltask-${crypto.randomUUID()}`, listRow.id, plan.slateTaskId, plan.points, listRow.id, plan.slateTaskId);
    }
    return out;
  });

  return {
    created,
    existing: 0,
    unassigned: created.filter((job) => !job.assignedTo).length,
  };
}

async function countJobs(listId: string): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const row = await db.prepare(`SELECT count(*)::int AS n FROM jobs WHERE list_id = ?`).get(listId) as any;
  return row?.n ?? 0;
}

/** DB rows are snake_case; the API contract for generation is camelCase. */
function toGeneratedJob(job: any, dueDate: Date): GeneratedJob {
  return {
    id: job.id,
    listId: job.list_id,
    slateTaskId: job.slate_task_id,
    assignedTo: job.assigned_to || undefined,
    name: job.name,
    points: job.points || 0,
    status: job.status,
    dueDate: job.due_date ? new Date(job.due_date) : dueDate,
  };
}

// ─── Household sweep ────────────────────────────────────────────────

/**
 * Converge every active slate that is due on the given local day, and return
 * the jobs that were created — assigned or not.
 *
 * @param localDate the household's day, `YYYY-MM-DD`. Omitted means the
 *   household's current local day, which is the only day generation targets
 *   (D8) — the UTC instant is never the day.
 * @param now the instant the caller believes it is. Only the D8 guard uses it,
 *   and it is a parameter so the tick can be driven through a simulated week:
 *   "is this day in the future" must be asked of the same clock that planned
 *   the day.
 *
 * Returning unassigned jobs is the gap #2 fix: the old no-rotation branch
 * inserted jobs and then returned an empty array, so every count built on top
 * of it lied.
 */
export async function autoGenerateJobs(
  householdId: string,
  localDate?: string,
  now: Date = new Date(),
): Promise<GeneratedJob[]> {
  const { getSlatesByHousehold } = await import("@/lib/db/service");

  const householdToday = todayIn(await getHouseholdTimezone(householdId), now);
  const day = localDate || householdToday;

  // D8: generation targets the household's current local day, plus past
  // catch-up. A future day is not merely pointless — creating tomorrow's list
  // closes today's (D14) and would retire today's unfinished work, mid-day.
  if (day > householdToday) {
    logWarn({ day, householdToday }, "[autoGen] refusing to generate for a future day");
    return [];
  }

  const rawSlates = await getSlatesByHousehold(householdId);

  if (!rawSlates || rawSlates.length === 0) return [];

  // Normalize snake_case DB columns to camelCase for shouldGenerateList
  const slates = rawSlates.map((s: any) => ({
    ...s,
    isActive: Boolean(s.is_active ?? s.isActive),
    createdAt: s.created_at || s.createdAt,
    frequency: s.frequency,
    interval: s.interval,
    schedule: s.schedule,
  }));

  const activeSlates = slates.filter((s: any) => shouldGenerateList(s, day));
  const allJobs: GeneratedJob[] = [];
  const failures: string[] = [];

  for (const slate of activeSlates) {
    try {
      const result = await generateForSlateDay(slate.id, householdId, day);
      allJobs.push(...result.created);
    } catch (err) {
      // One broken slate must not cost the household every other slate's work.
      // It is recorded, the sweep continues, and the caller is told at the end —
      // with the jobs that *were* created, so run records stay honest.
      logError({ err: String(err), slateId: slate.id }, "[autoGen] generation failed for a slate");
      failures.push(`${slate.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (failures.length > 0) {
    throw new GenerationError(
      `generation failed for ${failures.length} slate(s): ${failures.join("; ")}`,
      allJobs,
      failures,
    );
  }

  return allJobs;
}
