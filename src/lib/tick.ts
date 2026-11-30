/**
 * The tick — what turns "the board is empty forever" into work that appears.
 *
 * One run (P5, §9 of the generation plan) has three parts:
 *
 *   plan     reclaim leases that expired, then insert one `pending` unit per
 *            household that has no unit for **its own** local day. The day key
 *            comes from `households.timezone`, never from the server's clock.
 *   claim    take one unit at a time with `for update skip locked`. A second
 *            instance takes a different unit instead of blocking on this one,
 *            and a crashed instance's unit comes back when its lease expires.
 *   execute  generate today, catch up one missed occurrence per slate, retire
 *            what the calendar has moved past. Counts land on the unit and,
 *            accumulated, on the run record.
 *
 * What it deliberately does not do:
 *
 *   - it never tops up an existing list (D21). The list row is the ledger, so a
 *     deleted chore stays deleted; reconcile-on-edit (§8) is the one top-up.
 *   - it closes no lists. Generating a replacement list closes its predecessors
 *     inside that same transaction (D14), which is the only moment a list is
 *     replaced.
 *   - it writes no points. Auto-approval goes through `completeJob()`.
 *
 * Everything takes `now` as an argument rather than reading the clock, so a
 * test can drive a week in a few calls and a manual run can name the day it
 * means.
 */
import { getDb } from "@/db";
import { autoGenerateJobs, generateForSlateDay } from "./slateAutoGen";
import { markLostJobs } from "./retirement";
import { getListBySlateAndDate, getHouseholdTimezone, getSlatesByHousehold } from "./db/service";
import { addDaysToLocalDate, getEffectiveDays, startOfLocalDay, todayIn } from "./schedule";
import { getFrequencyDays, shouldGenerateList } from "./points";
import { error as logError } from "./logger.server";

// ─── Constants ──────────────────────────────────────────────────────

/** The only work unit there is today: one household, one local day. */
export const UNIT_SLOT = "day";

/** After this many attempts a unit is `failed` and is not claimed again. */
export const MAX_ATTEMPTS = 3;

/**
 * How long a claim is believed. Shorter than the 15-minute interval on purpose:
 * a unit still running after this is presumed crashed. Generation is
 * idempotent, so a slow unit that gets reclaimed twice is expensive, not wrong.
 */
export const LEASE_MS = 10 * 60 * 1000;

/**
 * A failed unit is not claimable again until this much later. Without it the
 * execute loop would hammer the same poison household three times in one tick
 * and mark it failed before anyone had a chance to fix it.
 */
export const RETRY_BACKOFF_MS = 5 * 60 * 1000;

/**
 * The catch-up window is one slate interval (7/14/30 days), capped so a badly
 * configured monthly slate cannot make a tick walk back years. Only the most
 * recent missed occurrence is generated anyway.
 */
const CATCH_UP_CAP_DAYS = 31;

// ─── Types ──────────────────────────────────────────────────────────

export interface UnitResult {
  householdId: string;
  localDate: string;
  status: "done" | "retrying" | "failed" | "skipped";
  jobsCreated: number;
  jobsLost: number;
  jobsAutoDone: number;
  /** Slates that got a catch-up list, as `<slateId>@<localDate>`. */
  caughtUp: string[];
  error?: string;
}

export interface TickResult {
  runId: string;
  householdsDue: number;
  unitsPlanned: number;
  unitsDone: number;
  unitsFailed: number;
  jobsCreated: number;
  jobsLost: number;
  jobsAutoDone: number;
  units: UnitResult[];
}

interface ClaimedUnit {
  id: string;
  household_id: string;
  local_date: string;
  attempts: number;
}

// ─── Per-unit work ──────────────────────────────────────────────────

/**
 * Everything one household needs for one of its local days, in order.
 *
 * This is the only implementation of "run a household's day": the tick calls it
 * per unit, and the leader-facing "Generate now" button calls it directly for
 * the caller's household. A third copy would drift.
 *
 * @param localDate the household's day key, `YYYY-MM-DD`
 * @param now the instant this run believes it is; the tick hands over its own
 *   clock so a simulated week reaches generation's future-day guard (D8).
 */
export async function runHouseholdDay(
  householdId: string,
  localDate: string,
  now: Date = new Date(),
): Promise<Omit<UnitResult, "status" | "error">> {
  // 1. Today's lists and jobs for every slate that is due (§5 converge). This
  //    refuses a future day (D8), which is why catch-up only ever looks back.
  const generated = await autoGenerateJobs(householdId, localDate, now);

  // 2. A slate whose most recent occurrence was missed during an outage still
  //    gets its week — but only when nothing newer exists for it, or the work
  //    would be retired the moment it was created (D8).
  const caughtUp = await catchUpMissedOccurrences(householdId, localDate);

  // 3. Retirement, including auto-approval of `under_review` work (D11). Runs
  //    after generation because it retires a slate's earlier lists only once a
  //    newer one exists.
  const retired = await markLostJobs(householdId, localDate);

  return {
    householdId,
    localDate,
    jobsCreated: generated.length + caughtUp.created,
    jobsLost: retired.lost,
    jobsAutoDone: retired.autoApproved,
    caughtUp: caughtUp.slates,
  };
}

/**
 * How far back a slate may still be worth catching up: one of its own intervals.
 *
 * A daily slate's window is a single day, which is what stops a missed daily
 * occurrence from being backfilled into work that is already lost (D8). A
 * weekly slate's window is seven, so an outage that swallowed Monday still
 * yields this week's list on Wednesday.
 */
export function catchUpWindowDays(slate: {
  schedule?: string | null;
  frequency?: string | null;
  interval?: number | null;
}): number {
  let days = 0;
  if (slate.schedule) {
    try {
      days = getEffectiveDays(JSON.parse(slate.schedule));
    } catch {
      days = 0; // Bad JSON is a schedule problem, not a reason to backfill
    }
  }
  if (!days) days = getFrequencyDays(slate.frequency || "weekly", slate.interval || 1);
  return Math.max(1, Math.min(Math.round(days), CATCH_UP_CAP_DAYS));
}

/**
 * Generate the one most recent occurrence a slate missed, if it missed one.
 *
 * "Missed" is measured against the slate's own schedule, so the day handed to
 * `generateForSlateDay` is always one it is due on — anything else would (quite
 * correctly) create nothing.
 */
async function catchUpMissedOccurrences(
  householdId: string,
  localDate: string,
): Promise<{ created: number; slates: string[] }> {
  const slates = await getSlatesByHousehold(householdId);
  const out = { created: 0, slates: [] as string[] };

  for (const slate of slates) {
    const shape = {
      isActive: true,
      createdAt: slate.created_at,
      frequency: slate.frequency,
      interval: slate.interval,
      schedule: slate.schedule,
    };

    const window = catchUpWindowDays(shape);
    let missedDay: string | null = null;
    for (let back = 1; back <= window; back += 1) {
      const day = addDaysToLocalDate(localDate, -back);
      if (shouldGenerateList(shape, day)) {
        missedDay = day;
        break;
      }
    }
    if (!missedDay) continue;

    // Something newer already exists for this slate (today's list, say). The
    // missed day is history: generation would create work that retirement
    // immediately loses, which is noise the plan explicitly refuses (D8).
    const latest = await getListBySlateAndDate(slate.id, localDate);
    if (latest && new Date(latest.start_date) >= startOfLocalDay(missedDay, "UTC")) continue;

    const result = await generateForSlateDay(slate.id, householdId, missedDay);
    if (result.created.length === 0) continue;
    out.created += result.created.length;
    out.slates.push(`${slate.id}@${missedDay}`);
  }

  return out;
}

// ─── Plan ───────────────────────────────────────────────────────────

/**
 * Reclaim units whose lease expired.
 *
 * A lease that ran out with every attempt spent is dead rather than retryable;
 * it is marked `failed` first so the reclaim below does not hand it back as
 * `pending` forever. Then every other expired lease returns to `pending`.
 */
async function reclaimLeases(now: Date): Promise<number> {
  const db = getDb();
  const iso = now.toISOString();

  await db
    .prepare(
      `UPDATE run_units
          SET status = 'failed',
              lease_expires_at = NULL,
              last_error = COALESCE(last_error, 'lease expired after ' || ? || ' attempts')
        WHERE status = 'running' AND attempts >= ? AND lease_expires_at < ?`,
    )
    .run(String(MAX_ATTEMPTS), MAX_ATTEMPTS, iso);

  const res = await db
    .prepare(
      `UPDATE run_units
          SET status = 'pending', lease_expires_at = NULL
        WHERE status = 'running' AND lease_expires_at < ?`,
    )
    .run(iso);
  return res.rowCount;
}

/**
 * Insert a `pending` unit for every household that has none for its local day.
 *
 * `due_at` is that day's local midnight as an instant, so ordering by `due_at`
 * works across zones: the household that has been awake longest goes first.
 * The conflict target is the same unique key that makes a second insert for the
 * same day a no-op — the table's uniqueness is the plan's lock.
 */
async function planDay(
  now: Date,
): Promise<{ householdsDue: number; unitsPlanned: number }> {
  const db = getDb();
  const households = (await db
    .prepare(`SELECT id, timezone FROM households`)
    .all()) as { id: string; timezone: string | null }[];

  if (households.length === 0) return { householdsDue: 0, unitsPlanned: 0 };

  const values: string[] = [];
  const params: any[] = [];
  for (const household of households) {
    const timezone = household.timezone || "UTC";
    const localDate = todayIn(timezone, now);
    values.push(`(?, ?, ?, '${UNIT_SLOT}', ?, 'pending')`);
    params.push(
      `unit-${crypto.randomUUID()}`,
      household.id,
      localDate,
      startOfLocalDay(localDate, timezone).toISOString(),
    );
  }

  const inserted = (await db
    .prepare(
      `INSERT INTO run_units (id, household_id, local_date, slot, due_at, status)
       VALUES ${values.join(", ")}
       ON CONFLICT (household_id, local_date, slot) DO NOTHING
       RETURNING id`,
    )
    .all(...params)) as { id: string }[];

  // `households_due` and `units_planned` coincide while there is one slot per
  // household per day. They are recorded separately because the second slot is
  // the obvious next thing to add, and then they will not.
  return { householdsDue: inserted.length, unitsPlanned: inserted.length };
}

// ─── Claim ──────────────────────────────────────────────────────────

/**
 * Take the oldest claimable unit and stamp it with a lease.
 *
 * `for update skip locked` is the whole concurrency story: the subquery locks
 * the row it picked, and a second instance running the same statement skips a
 * locked row instead of waiting for it, so the two take different units. The
 * predicate is also what makes retries bounded — an exhausted unit is never
 * selected, and a unit that failed recently is invisible until its backoff has
 * passed (`lease_expires_at` doubles as "not before" while pending).
 */
async function claimNextUnit(now: Date): Promise<ClaimedUnit | null> {
  const iso = now.toISOString();
  const leaseUntil = new Date(now.getTime() + LEASE_MS).toISOString();

  const row = (await getDb()
    .prepare(
      `UPDATE run_units
          SET status = 'running',
              attempts = attempts + 1,
              claimed_at = ?,
              lease_expires_at = ?,
              last_error = NULL
        WHERE id = (
          SELECT id FROM run_units
           WHERE status = 'pending'
             AND attempts < ?
             AND due_at <= ?
             AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
           ORDER BY due_at, created_at
           LIMIT 1
           FOR UPDATE SKIP LOCKED
        )
        RETURNING id, household_id, local_date, attempts`,
    )
    .get(iso, leaseUntil, MAX_ATTEMPTS, iso, iso)) as ClaimedUnit | undefined;

  return row ?? null;
}

// ─── Record ─────────────────────────────────────────────────────────

interface RunCounts {
  householdsDue: number;
  unitsPlanned: number;
  unitsDone: number;
  unitsFailed: number;
  jobsCreated: number;
  jobsLost: number;
  jobsAutoDone: number;
}

/**
 * Close the run record.
 *
 * `started_at` is the tick's clock (the `now` it was handed); `finished_at` is
 * the wall clock when the work actually stopped. In production they are a few
 * seconds apart; a test that simulates a future day will record a
 * `finished_at` that is earlier, which is the honest way to say "this run
 * happened now, about then".
 */
async function recordRun(runId: string, counts: RunCounts, error: string | null): Promise<void> {
  await getDb()
    .prepare(
      `UPDATE scheduler_runs
          SET finished_at = ?, households_due = ?, units_planned = ?, units_done = ?,
              units_failed = ?, jobs_created = ?, jobs_lost = ?, jobs_auto_done = ?, error = ?
        WHERE id = ?`,
    )
    .run(
      new Date().toISOString(),
      counts.householdsDue,
      counts.unitsPlanned,
      counts.unitsDone,
      counts.unitsFailed,
      counts.jobsCreated,
      counts.jobsLost,
      counts.jobsAutoDone,
      error,
      runId,
    );
}

/** Trim an error for the column and for the log line. */
function messageOf(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.length > 1000 ? `${text.slice(0, 997)}...` : text;
}

// ─── The tick ───────────────────────────────────────────────────────

/**
 * Plan, claim and execute one pass over every household's local day.
 *
 * Callable with an arbitrary `now`, which is the only thing that makes a
 * simulated week possible: every day key, due test and lease deadline is
 * derived from it rather than from the database's clock.
 *
 * A unit that throws does not abort the run. It is retried (up to
 * `MAX_ATTEMPTS`, with a backoff) and then recorded as `failed` with its
 * message, while every other household proceeds — one poison household must
 * not cost the rest of the house its morning.
 *
 * Throws only if the run itself cannot be planned or claimed; in that case the
 * run record carries the error so the failure is visible, not just logged.
 */
export async function runTick(now: Date = new Date()): Promise<TickResult> {
  const db = getDb();
  const runId = `run-${crypto.randomUUID()}`;

  await db
    .prepare(`INSERT INTO scheduler_runs (id, started_at) VALUES (?, ?)`)
    .run(runId, now.toISOString());

  const counts: RunCounts = {
    householdsDue: 0,
    unitsPlanned: 0,
    unitsDone: 0,
    unitsFailed: 0,
    jobsCreated: 0,
    jobsLost: 0,
    jobsAutoDone: 0,
  };
  const units: UnitResult[] = [];

  try {
    await reclaimLeases(now);

    const plan = await planDay(now);
    counts.householdsDue = plan.householdsDue;
    counts.unitsPlanned = plan.unitsPlanned;

    for (;;) {
      const unit = await claimNextUnit(now);
      if (!unit) break;

      // A unit left over from an outage is not worth doing: D8 says generation
      // targets the household's current local day, and backfilling a whole past
      // day would create work that retirement loses in the same pass. The
      // occurrence a family actually missed is caught up per slate instead.
      const currentDay = todayIn(await getHouseholdTimezone(unit.household_id), now);
      if (currentDay !== unit.local_date) {
        const reason = `skipped: the household's day is now ${currentDay}`;
        await db
          .prepare(
            `UPDATE run_units SET status = 'skipped', lease_expires_at = NULL, last_error = ?
              WHERE id = ?`,
          )
          .run(reason, unit.id);
        units.push({
          householdId: unit.household_id,
          localDate: unit.local_date,
          status: "skipped",
          jobsCreated: 0,
          jobsLost: 0,
          jobsAutoDone: 0,
          caughtUp: [],
          error: reason,
        });
        continue;
      }

      try {
        const result = await runHouseholdDay(unit.household_id, unit.local_date, now);

        // Releasing the lease on completion is what stops a finished unit from
        // being reclaimed as "crashed" ten minutes later.
        await db
          .prepare(
            `UPDATE run_units SET status = 'done', lease_expires_at = NULL, last_error = NULL
              WHERE id = ?`,
          )
          .run(unit.id);

        counts.unitsDone += 1;
        counts.jobsCreated += result.jobsCreated;
        counts.jobsLost += result.jobsLost;
        counts.jobsAutoDone += result.jobsAutoDone;
        units.push({ ...result, status: "done" });
      } catch (err) {
        const message = messageOf(err);
        const exhausted = Number(unit.attempts) >= MAX_ATTEMPTS;
        await db
          .prepare(
            `UPDATE run_units SET status = ?, lease_expires_at = ?, last_error = ? WHERE id = ?`,
          )
          .run(
            exhausted ? "failed" : "pending",
            exhausted ? null : new Date(now.getTime() + RETRY_BACKOFF_MS).toISOString(),
            message,
            unit.id,
          );

        if (exhausted) counts.unitsFailed += 1;
        logError(
          {
            err: message,
            householdId: unit.household_id,
            localDate: unit.local_date,
            attempts: unit.attempts,
            exhausted,
          },
          "[tick] household unit failed",
        );
        units.push({
          householdId: unit.household_id,
          localDate: unit.local_date,
          status: exhausted ? "failed" : "retrying",
          jobsCreated: 0,
          jobsLost: 0,
          jobsAutoDone: 0,
          caughtUp: [],
          error: message,
        });
      }
    }
  } catch (err) {
    await recordRun(runId, counts, messageOf(err));
    throw err;
  }

  await recordRun(runId, counts, null);

  return { runId, ...counts, units };
}

/** The most recent finished run, for a status surface. Null when none exists. */
export async function lastFinishedRun(): Promise<{
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  jobsCreated: number;
  unitsDone: number;
} | null> {
  const row = (await getDb()
    .prepare(
      `SELECT started_at, finished_at, error, jobs_created, units_done
         FROM scheduler_runs
        WHERE finished_at IS NOT NULL
        ORDER BY finished_at DESC
        LIMIT 1`,
    )
    .get()) as any;
  if (!row) return null;
  return {
    startedAt: row.started_at,
    finishedAt: row.finished_at ?? null,
    error: row.error ?? null,
    jobsCreated: row.jobs_created ?? 0,
    unitsDone: row.units_done ?? 0,
  };
}
