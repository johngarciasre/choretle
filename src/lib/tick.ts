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
import { runWithRequestId } from "@/db/tenant";
import { autoGenerateJobs, generateForSlateDay, GenerationError } from "./slateAutoGen";
import { markLostJobs } from "./retirement";
import { expireTakeovers } from "./review";
import { getListBySlateAndDate, getHouseholdTimezone, getSlatesByHousehold } from "./db/service";
import { addDaysToLocalDate, getEffectiveDays, startOfLocalDay, todayIn } from "./schedule";
import { getFrequencyDays, shouldGenerateList } from "./points";
import { publishNotification } from "@/lib/notifications/notify";
import { ensureSeasonRoll } from "@/lib/awards/close";
import { error as logError } from "./logger.server";
import { withSpan } from "./tracing";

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

/** Households per planning insert. Well under the 65535 bind-parameter ceiling. */
const PLAN_BATCH_SIZE = 500;

// ─── Types ──────────────────────────────────────────────────────────

export interface UnitResult {
  householdId: string;
  localDate: string;
  status: "done" | "retrying" | "failed" | "skipped";
  jobsCreated: number;
  jobsLost: number;
  jobsAutoDone: number;
  /** Takeover requests expired before retirement in this unit. */
  takeoversExpired: number;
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
  unitsSkipped: number;
  jobsCreated: number;
  jobsLost: number;
  jobsAutoDone: number;
  takeoversExpired: number;
  units: UnitResult[];
}

/** A household-day's work, plus anything that went wrong while doing it. */
export interface HouseholdDay {
  householdId: string;
  localDate: string;
  jobsCreated: number;
  jobsLost: number;
  jobsAutoDone: number;
  /** Takeover requests expired before retirement in this day. */
  takeoversExpired: number;
  /** Slates that got a catch-up list, as `<slateId>@<localDate>`. */
  caughtUp: string[];
  /** Phase failures, already formatted. Empty means the day is complete. */
  errors: string[];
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
): Promise<HouseholdDay> {
  const failures: string[] = [];
  let jobsCreated = 0;
  let jobsLost = 0;
  let jobsAutoDone = 0;
  let takeoversExpired = 0;
  let caughtUpSlates: string[] = [];

  // Each phase is isolated. One malformed slate must not cost the household its
  // whole day — and in particular must never stop retirement, because that is
  // what auto-approves submitted work (D11) and retires the stale pile.
  //
  // 0. Roll the season boundary before generation. A failed close must not cost
  //    the household its day: the open period is still there, so the next tick
  //    retries it. Deliberately not pushed onto `failures` (plan §4) — a
  //    half-written close is impossible because closeSeason is one transaction.
  try {
    const tz = await getHouseholdTimezone(householdId);
    await ensureSeasonRoll(householdId, tz, localDate);
  } catch (err) {
    logError(
      { err: messageOf(err), localDate },
      "[tick] season roll failed",
    );
  }

  // 1. Today's lists and jobs for every slate that is due (§5 converge). This
  //    refuses a future day (D8), which is why catch-up only ever looks back.
  try {
    const generated = await autoGenerateJobs(householdId, localDate, now);
    jobsCreated += generated.length;
  } catch (err) {
    // A partial sweep still created work; report it rather than zero.
    if (err instanceof GenerationError) jobsCreated += err.created.length;
    failures.push(`generate: ${messageOf(err)}`);
  }

  // 2. A slate whose most recent occurrence was missed during an outage still
  //    gets its week — but only when nothing newer exists for it, or the work
  //    would be retired the moment it was created (D8).
  try {
    const caughtUp = await catchUpMissedOccurrences(householdId, localDate);
    jobsCreated += caughtUp.created;
    caughtUpSlates = caughtUp.slates;
  } catch (err) {
    failures.push(`catch-up: ${messageOf(err)}`);
  }

  // 3. Expire abandoned takeover requests **before** retirement (§8). A live
  //    request freezes its job from being lost, so expiring first lets this same
  //    tick retire the work it was pinning open instead of waiting an interval.
  //    Isolated like every other phase: an expiry error must never stop
  //    retirement, which is what auto-approves submitted work (D11).
  try {
    takeoversExpired += await expireTakeovers(householdId, now);
  } catch (err) {
    failures.push(`expire: ${messageOf(err)}`);
  }

  // 4. Retirement, including auto-approval of `under_review` work (D11). Runs
  //    after generation because it retires a slate's earlier lists only once a
  //    newer one exists — generation has been *attempted*, which is what the
  //    ordering needs.
  try {
    const retired = await markLostJobs(householdId, localDate);
    jobsLost += retired.lost;
    jobsAutoDone += retired.autoApproved;
  } catch (err) {
    failures.push(`retire: ${messageOf(err)}`);
  }

  return {
    householdId,
    localDate,
    jobsCreated,
    jobsLost,
    jobsAutoDone,
    takeoversExpired,
    caughtUp: caughtUpSlates,
    errors: failures,
  };
}

/**
 * How far back a slate may still be worth catching up: one of its own intervals.
 *
 * A daily slate's window is a single day, so only yesterday is ever considered.
 * What actually stops a missed occurrence from being backfilled into work that
 * retirement loses in the same pass is the "something newer exists" check in
 * `catchUpMissedOccurrences`, not this window (D8). A weekly slate's window is
 * seven, so an outage that swallowed Monday still yields this week's list on
 * Wednesday.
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

  const rows: Array<{ householdId: string; localDate: string; dueAt: string }> = [];
  for (const household of households) {
    const timezone = household.timezone || "UTC";
    const localDate = todayIn(timezone, now);
    rows.push({
      householdId: household.id,
      localDate,
      dueAt: startOfLocalDay(localDate, timezone).toISOString(),
    });
  }

  // Chunked: four bind parameters per household and Postgres caps a statement at
  // 65535, so one multi-row insert would fail the whole tick at ~16k households.
  let planned = 0;
  for (let start = 0; start < rows.length; start += PLAN_BATCH_SIZE) {
    const batch = rows.slice(start, start + PLAN_BATCH_SIZE);
    const values: string[] = [];
    const params: any[] = [];
    for (const row of batch) {
      values.push(`(?, ?, ?, '${UNIT_SLOT}', ?, 'pending')`);
      params.push(`unit-${crypto.randomUUID()}`, row.householdId, row.localDate, row.dueAt);
    }

    // `failed` is terminal for an *attempt*, never for the day. Without the
    // DO UPDATE a fifteen-minute blip (three attempts, five minutes apart) would
    // cost the household its entire day: nothing re-plans the key, and every
    // later run reports a clean no-op. Reviving resets the attempt budget so the
    // next tick tries again, which is what a retryable failure deserves.
    const inserted = (await db
      .prepare(
        `INSERT INTO run_units (id, household_id, local_date, slot, due_at, status)
         VALUES ${values.join(", ")}
         ON CONFLICT (household_id, local_date, slot) DO UPDATE
            SET status = 'pending',
                attempts = 0,
                claimed_at = NULL,
                lease_expires_at = NULL
          WHERE run_units.status = 'failed'
            AND run_units.local_date = EXCLUDED.local_date
         RETURNING id`,
      )
      .all(...params)) as { id: string }[];
    planned += inserted.length;
  }

  // `households_due` and `units_planned` coincide while there is one slot per
  // household per day. They are recorded separately because the second slot is
  // the obvious next thing to add, and then they will not.
  return { householdsDue: planned, unitsPlanned: planned };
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
              lease_expires_at = ?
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

/**
 * Push a running unit's lease out.
 *
 * Called between the short planning work and the long per-household work, so a
 * slow household is not mistaken for a crashed one and run twice. Guarded on
 * `status = 'running'`: if the lease was already reclaimed, this does nothing and
 * the second claimant owns the unit.
 */
async function renewLease(unitId: string, now: Date, db = getDb()): Promise<void> {
  await db
    .prepare(
      `UPDATE run_units SET lease_expires_at = ?
        WHERE id = ? AND status = 'running'`,
    )
    .run(new Date(now.getTime() + LEASE_MS).toISOString(), unitId);
}

// ─── Record ─────────────────────────────────────────────────────────

interface RunCounts {
  householdsDue: number;
  unitsPlanned: number;
  unitsDone: number;
  unitsFailed: number;
  unitsSkipped: number;
  jobsCreated: number;
  jobsLost: number;
  jobsAutoDone: number;
  takeoversExpired: number;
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
          SET finished_at = greatest(?, started_at), households_due = ?, units_planned = ?, units_done = ?,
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
    unitsSkipped: 0,
    jobsCreated: 0,
    jobsLost: 0,
    jobsAutoDone: 0,
    takeoversExpired: 0,
  };
  const units: UnitResult[] = [];

  // Dynamic: keeps prom-client out of the edge instrumentation graph, exactly
  // like the tick itself is loaded. The module is cached after the first run.
  const metrics = await import("./metrics");
  const tickStart = performance.now();
  metrics.tickStarted();
  let succeeded = false;

  try {
    // One span around the whole run; the per-unit child spans nest under it.
    await withSpan(
      "choretle.tick",
      async (span) => {
        // Enter a request-id-only scope for the whole run so every writer below
        // stamps `tick:<runId>` without threading the id through each call. No
        // household scope, so statements still run as the table owner (as before).
        await runWithRequestId(`tick:${runId}`, async () => {
          await reclaimLeases(now);

          const plan = await planDay(now);
          counts.householdsDue = plan.householdsDue;
          counts.unitsPlanned = plan.unitsPlanned;

          for (;;) {
            const unit = await claimNextUnit(now);
            if (!unit) break;

            // Everything about this unit — including deciding whether it is stale —
            // runs inside one try. An await outside it used to let a single
            // household's failure escape into the outer catch, which aborts the run
            // and leaves the claimed unit `running` until its lease expires, so every
            // household behind it silently got nothing.
            let result: HouseholdDay | null = null;
            let failure: string | null = null;

            try {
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
                counts.unitsSkipped += 1;
                units.push({
                  householdId: unit.household_id,
                  localDate: unit.local_date,
                  status: "skipped",
                  jobsCreated: 0,
                  jobsLost: 0,
                  jobsAutoDone: 0,
                  takeoversExpired: 0,
                  caughtUp: [],
                  error: reason,
                });
                continue;
              }

              // Extend the lease before the long phase: a unit that takes longer than
              // one lease period must not look crashed and be run twice.
              await renewLease(unit.id, now, db);
              result = await withSpan(
                "choretle.household-day",
                async (span) => {
                  const day = await runHouseholdDay(unit.household_id, unit.local_date, now);
                  // Outcome counts only — never the household id, the caught-up slate
                  // ids, or error text (T2, O3 applies to traces too).
                  span?.setAttributes({
                    jobs_created: day.jobsCreated,
                    jobs_lost: day.jobsLost,
                    jobs_auto_done: day.jobsAutoDone,
                    takeovers_expired: day.takeoversExpired,
                    caught_up_count: day.caughtUp.length,
                    error_count: day.errors.length,
                  });
                  return day;
                },
                { run_id: runId, unit_id: unit.id, local_date: unit.local_date },
              );
              if (result.errors.length > 0) failure = result.errors.join("; ");
            } catch (err) {
              failure = messageOf(err);
            }

            // Counts are accumulated whether or not the unit finished: a day that
            // created four chores and then failed to retire must not report zero.
            if (result) {
              counts.jobsCreated += result.jobsCreated;
              counts.jobsLost += result.jobsLost;
              counts.jobsAutoDone += result.jobsAutoDone;
              counts.takeoversExpired += result.takeoversExpired;
            }

            if (failure === null && result) {
              // Releasing the lease on completion is what stops a finished unit from
              // being reclaimed as "crashed" ten minutes later.
              await db
                .prepare(
                  `UPDATE run_units SET status = 'done', lease_expires_at = NULL, last_error = NULL
                    WHERE id = ?`,
                )
                .run(unit.id);

              counts.unitsDone += 1;
              units.push({ ...result, status: "done" });
              continue;
            }

            const message = failure ?? "unknown failure";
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
              jobsCreated: result?.jobsCreated ?? 0,
              jobsLost: result?.jobsLost ?? 0,
              jobsAutoDone: result?.jobsAutoDone ?? 0,
              takeoversExpired: result?.takeoversExpired ?? 0,
              caughtUp: result?.caughtUp ?? [],
              error: message,
            });
          }

          // P3: one auto-approval digest per household-day whose units auto-approved
          // work. Counts come off `UnitResult`; the publisher never throws, so this
          // cannot fail the tick. Dedupe makes a re-run for the same day a no-op.
          await publishAutoApprovalDigests(units);
        });

        // Only a completed run gets the counts; a throwing run ends the span
        // without them and is visible through its error record instead.
        span?.setAttributes({
          households_due: counts.householdsDue,
          units_planned: counts.unitsPlanned,
          units_done: counts.unitsDone,
          units_failed: counts.unitsFailed,
          units_skipped: counts.unitsSkipped,
          jobs_created: counts.jobsCreated,
          jobs_lost: counts.jobsLost,
          jobs_auto_done: counts.jobsAutoDone,
          takeovers_expired: counts.takeoversExpired,
        });
      },
      { run_id: runId },
    );
    succeeded = true;
  } catch (err) {
    await recordRun(runId, counts, messageOf(err));
    throw err;
  } finally {
    metrics.tickFinished();
    const seconds = (performance.now() - tickStart) / 1000;
    if (succeeded) {
      metrics.recordTick(counts, seconds);
    } else {
      // A throwing run still ran; its duration is worth having even though the
      // outcome counters describe a complete run only.
      metrics.recordTickDuration(seconds);
    }
  }

  await recordRun(runId, counts, null);

  return { runId, ...counts, units };
}

/**
 * P3: publish at most one digest per household-day. A day can be split across
 * retried units, so counts are summed by `(householdId, localDate)` before
 * publishing. Units that auto-approved nothing are skipped; the dedupe key is
 * the day, so a second run for the same day cannot double-notify.
 */
async function publishAutoApprovalDigests(units: UnitResult[]): Promise<void> {
  const byHouseholdDay = new Map<
    string,
    { householdId: string; localDate: string; count: number }
  >();
  for (const unit of units) {
    if (unit.jobsAutoDone <= 0) continue;
    const key = `${unit.householdId}\u0000${unit.localDate}`;
    const entry =
      byHouseholdDay.get(key) ?? {
        householdId: unit.householdId,
        localDate: unit.localDate,
        count: 0,
      };
    entry.count += unit.jobsAutoDone;
    byHouseholdDay.set(key, entry);
  }
  for (const entry of byHouseholdDay.values()) {
    await publishNotification({
      householdId: entry.householdId,
      type: "auto_approval_digest",
      payload: { count: entry.count, localDate: entry.localDate },
      audience: { kind: "role", role: "parent" },
      dedupeKey: `digest:${entry.localDate}`,
    });
  }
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
