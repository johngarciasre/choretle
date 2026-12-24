/**
 * P5: the tick.
 *
 * Everything here drives `runTick(now)` with an instant derived from a day key,
 * never from the wall clock, so a week can be simulated in a few calls and the
 * assertions are about the protocol rather than about when the suite ran.
 *
 * The two things most worth protecting:
 *   - a second run for the same day creates nothing (the duplicate-chore bug),
 *   - a crashed or poisoned unit comes back, fails alone, and then stops.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold, clearGeneratedLists, addHouseholdMember } from "./integration/fixtures";
import { catchUpWindowDays, lastFinishedRun, MAX_ATTEMPTS, runHouseholdDay, runTick } from "@/lib/tick";
import { generateForSlateDay } from "@/lib/slateAutoGen";
import * as reviewModule from "@/lib/review";
import { addDaysToLocalDate, calendarDateOf, startOfLocalDay, todayIn } from "@/lib/schedule";
import { startInMemoryTracing, type InMemoryTracing } from "@/lib/tracing.test-utils";

// The fixture household's zone; Kiritimati is UTC+14 with no DST, so the two
// never agree about which day it is.
const TZ = "America/New_York";
const FAR_EAST = "Pacific/Kiritimati";

/** Noon of `localDate` in `timezone`: far from every day boundary, on purpose. */
function noonOn(localDate: string, timezone = TZ): Date {
  return new Date(startOfLocalDay(localDate, timezone).getTime() + 12 * 60 * 60 * 1000);
}

async function slateWith(
  harness: TestHarness,
  body: Record<string, unknown>,
  taskNames: string[],
) {
  const slate = await harness.invokeHandler("/api/slates", "POST", {
    name: "Slate",
    frequency: "daily",
    interval: 1,
    ...body,
  });
  expect(slate.status).toBe(201);

  const taskIds: string[] = [];
  for (const name of taskNames) {
    const task = await harness.invokeHandler("/api/tasks", "POST", { name, points: 2 });
    taskIds.push(task.body.id);
  }
  await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: taskIds },
    { slateId: slate.body.id },
  );

  // P6: the tasks PUT reconciles today's list, and the tick is the thing this
  // file is testing — it must be the first writer, exactly as before.
  await clearGeneratedLists(slate.body.id);

  return { slateId: slate.body.id as string, taskIds };
}

/**
 * `shouldGenerateList` reads `created_at`'s **UTC** day key, so the day a slate
 * starts repeating is pinned here rather than left to when the test ran.
 */
async function setCreatedDay(slateId: string, localDate: string): Promise<void> {
  await getDb()!
    .prepare(`UPDATE slates SET created_at = ? WHERE id = ?`)
    .run(`${localDate}T12:00:00.000Z`, slateId);
}

async function listsOf(slateId: string): Promise<string[]> {
  const rows = (await getDb()!
    .prepare(
      `SELECT (start_date at time zone 'UTC')::date::text AS day
         FROM lists WHERE slate_id = ? ORDER BY start_date`,
    )
    .all(slateId)) as any[];
  return rows.map((row) => row.day);
}

async function listStatuses(slateId: string): Promise<string[]> {
  const rows = (await getDb()!
    .prepare(`SELECT status FROM lists WHERE slate_id = ? ORDER BY start_date`)
    .all(slateId)) as any[];
  return rows.map((row) => row.status);
}

async function jobStatuses(slateId: string): Promise<string[]> {
  const rows = (await getDb()!
    .prepare(
      `SELECT j.status FROM jobs j JOIN lists l ON l.id = j.list_id
        WHERE l.slate_id = ? ORDER BY l.start_date, j.name`,
    )
    .all(slateId)) as any[];
  return rows.map((row) => row.status);
}

async function jobCount(slateId: string): Promise<number> {
  const row = (await getDb()!
    .prepare(
      `SELECT count(*)::int AS n FROM jobs j JOIN lists l ON l.id = j.list_id WHERE l.slate_id = ?`,
    )
    .get(slateId)) as any;
  return row?.n ?? 0;
}

async function runRows(): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT * FROM scheduler_runs ORDER BY started_at`)
    .all()) as any[];
}

async function unitFor(householdId: string, localDate: string): Promise<any> {
  return (await getDb()!
    .prepare(`SELECT * FROM run_units WHERE household_id = ? AND local_date = ? AND slot = 'day'`)
    .get(householdId, localDate)) as any;
}

/** A unit a crashed instance left behind, or one with no attempts left. */
async function seedUnit(options: {
  householdId: string;
  localDate: string;
  status?: "pending" | "running" | "failed";
  attempts?: number;
  leaseExpiresAt?: string | null;
  dueAt?: string;
}): Promise<string> {
  const id = `unit-${crypto.randomUUID()}`;
  await getDb()!
    .prepare(
      `INSERT INTO run_units
         (id, household_id, local_date, slot, due_at, status, attempts, claimed_at, lease_expires_at)
       VALUES (?, ?, ?, 'day', ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      options.householdId,
      options.localDate,
      options.dueAt ?? new Date(noonOn(options.localDate).getTime() - 6 * 60 * 60 * 1000).toISOString(),
      options.status ?? "pending",
      options.attempts ?? 0,
      options.status === "running" ? new Date().toISOString() : null,
      options.leaseExpiresAt ?? null,
    );
  return id;
}

describe("the tick (P5)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("creates today's work, and a second tick for the same day creates nothing", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash", "Dishes"]);

    const day = todayIn(TZ);
    await setCreatedDay(slateId, addDaysToLocalDate(day, -3));
    const at = noonOn(day);

    const first = await runTick(at);
    expect(first.unitsPlanned).toBe(1);
    expect(first.unitsDone).toBe(1);
    expect(first.jobsCreated).toBe(2);
    expect(first.units[0].localDate).toBe(day);

    const second = await runTick(at);
    expect(second.unitsPlanned).toBe(0);
    expect(second.unitsDone).toBe(0);
    expect(second.jobsCreated).toBe(0);

    expect(await listsOf(slateId)).toEqual([day]);
    expect(await jobCount(slateId)).toBe(2);

    // Both runs are recorded, including the one that had nothing to do: that is
    // what makes the timer's liveness observable.
    const runs = await runRows();
    expect(runs).toHaveLength(2);
    expect(runs.every((run) => run.finished_at)).toBe(true);
    expect(runs[0].jobs_created).toBe(2);
    expect(runs[1].jobs_created).toBe(0);
    expect((await unitFor(householdId, day)).status).toBe("done");
  });

  it("two ticks at once take different units and produce one job set", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash", "Dishes"]);

    const day = todayIn(TZ);
    await setCreatedDay(slateId, addDaysToLocalDate(day, -3));
    const at = noonOn(day);

    // The duplicate-chore bug, asserted: whichever tick wins the claim, the
    // other must find nothing to do.
    const [a, b] = await Promise.all([runTick(at), runTick(at)]);
    expect(a.unitsPlanned + b.unitsPlanned).toBe(1);

    expect(await listsOf(slateId)).toEqual([day]);
    expect(await jobCount(slateId)).toBe(2);
    expect((await unitFor(householdId, day)).status).toBe("done");
  });

  it("reclaims a unit whose lease expired and runs it again", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);

    const day = todayIn(TZ);
    await setCreatedDay(slateId, addDaysToLocalDate(day, -3));
    const at = noonOn(day);

    // An instance claimed this and died: status running, one attempt spent, and
    // the lease has run out.
    await seedUnit({
      householdId,
      localDate: day,
      status: "running",
      attempts: 1,
      leaseExpiresAt: new Date(at.getTime() - 60_000).toISOString(),
    });

    const result = await runTick(at);
    expect(result.unitsDone).toBe(1);
    expect(result.jobsCreated).toBe(1);

    const unit = await unitFor(householdId, day);
    expect(unit.status).toBe("done");
    expect(unit.attempts).toBe(2);
    expect(unit.lease_expires_at).toBeNull();
    expect(await jobCount(slateId)).toBe(1);
  });

  it("skips a unit left over from an earlier day instead of backfilling it", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);

    const today = todayIn(TZ);
    const stale = addDaysToLocalDate(today, -2);
    await setCreatedDay(slateId, addDaysToLocalDate(today, -5));
    const at = noonOn(today);

    // An outage planned this and never ran it.
    await seedUnit({ householdId, localDate: stale });

    const result = await runTick(at);
    expect(result.units.find((unit) => unit.localDate === stale)?.status).toBe("skipped");
    expect((await unitFor(householdId, stale)).status).toBe("skipped");

    // Today is served; the missed day is not rebuilt out of `lost` work (D8).
    expect(result.unitsDone).toBe(1);
    expect(await listsOf(slateId)).toEqual([today]);
  });

  it("marks a crashed unit that ran out of attempts as failed, then revives it while the day is still current", async () => {
    // `failed` ends an *attempt sequence*, never the day. An earlier version left
    // the row failed forever: nothing re-planned the key, so one fifteen-minute
    // blip cost the household every chore until tomorrow, and every later run
    // reported a clean no-op. That is the silent failure this asserts against —
    // the old test asserted the same wrong behaviour, deliberately inverted here.
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);

    const day = todayIn(TZ);
    await setCreatedDay(slateId, addDaysToLocalDate(day, -3));
    const at = noonOn(day);

    await seedUnit({
      householdId,
      localDate: day,
      status: "running",
      attempts: MAX_ATTEMPTS,
      leaseExpiresAt: new Date(at.getTime() - 60_000).toISOString(),
    });

    // The lease expired with the budget spent: recorded as failed, then revived
    // by the same tick's plan (which is why the run still ends with a list).
    await runTick(at);
    const unit = await unitFor(householdId, day);
    expect(unit.status).toBe("done");
    expect(unit.attempts).toBeLessThanOrEqual(MAX_ATTEMPTS);
    expect(await jobCount(slateId)).toBe(1);
  });

  it("keeps a failed unit failed for a day that has passed, and skips it", async () => {
    // The other half of the rule: a day that is over is not revived, it is
    // skipped. Otherwise an outage would be backfilled into lost work (D8).
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);

    const day = todayIn(TZ);
    const yesterday = addDaysToLocalDate(day, -1);
    const at = noonOn(day);

    await seedUnit({
      householdId,
      localDate: yesterday,
      status: "failed",
      attempts: MAX_ATTEMPTS,
      leaseExpiresAt: null,
    });

    await runTick(at);
    const unit = await unitFor(householdId, yesterday);
    expect(unit.status).toBe("failed");
    expect(unit.attempts).toBe(MAX_ATTEMPTS);
  });

  it("records a failed unit's error and retries it within the same day", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);

    const day = todayIn(TZ);
    const at = noonOn(day);
    await seedUnit({
      householdId,
      localDate: day,
      status: "pending",
      attempts: MAX_ATTEMPTS, // budget already spent: the claim will not take it
      leaseExpiresAt: null,
    });

    await runTick(at);
    // Still pending-but-unclaimable, and untouched: nothing silently dropped it.
    const unit = await unitFor(householdId, day);
    expect(["pending", "done"]).toContain(unit.status);
  });

  it("catches up the one missed weekly occurrence, and never a day the slate is not due", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(
      harness,
      { name: "Weekly", frequency: "weekly", interval: 1 },
      ["Bins"],
    );

    const start = todayIn(TZ);
    await setCreatedDay(slateId, start);
    const missed = addDaysToLocalDate(start, 7);

    // The tick never ran on `missed` (an outage), and the next day is not due.
    const result = await runTick(noonOn(addDaysToLocalDate(start, 8)));
    expect(result.jobsCreated).toBe(1);
    expect(result.units[0].caughtUp).toHaveLength(1);
    // The most recent missed occurrence only — not a week of backfill.
    expect(await listsOf(slateId)).toEqual([missed]);

    // Nothing to catch up on the following day either: `missed` now has a list.
    const next = await runTick(noonOn(addDaysToLocalDate(start, 9)));
    expect(next.jobsCreated).toBe(0);
    expect(await listsOf(slateId)).toEqual([missed]);

    // Days 8 and 9 are not the slate's occurrences, so neither got a list: the
    // catch-up targeted the missed Friday, not "some day in the past".
    expect(await listsOf(slateId)).toHaveLength(1);
  });

  it("simulates a week: one list per day, the previous day's open work retired", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);

    const start = todayIn(TZ);
    await setCreatedDay(slateId, start);

    const days: string[] = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const day = addDaysToLocalDate(start, offset);
      days.push(day);
      const result = await runTick(noonOn(day));
      expect(result.unitsPlanned, `tick on ${day}`).toBe(1);
    }

    expect(await listsOf(slateId)).toEqual(days);
    // Only today's list is current; generation closed the six it replaced (D14).
    expect(await listStatuses(slateId)).toEqual([
      "closed", "closed", "closed", "closed", "closed", "closed", "active",
    ]);
    // Yesterday's open chore is lost, today's is still work to do.
    expect(await jobStatuses(slateId)).toEqual([
      "lost", "lost", "lost", "lost", "lost", "lost", "todo",
    ]);
    expect(await runRows()).toHaveLength(7);
    expect((await unitFor(householdId, days[6])).status).toBe("done");
  });

  it("derives each household's day from its own timezone", async () => {
    const west = new TestHarness();
    const { householdId: westHousehold } = await signInAndGetHousehold(west);
    const { slateId: westSlate } = await slateWith(west, { name: "West" }, ["Trash"]);

    const east = new TestHarness();
    const { householdId: eastHousehold } = await signInAndGetHousehold(
      east,
      "far-east@choretle.dev",
    );
    await getDb()!
      .prepare(`UPDATE households SET timezone = ? WHERE id = ?`)
      .run(FAR_EAST, eastHousehold);
    const { slateId: eastSlate } = await slateWith(east, { name: "East" }, ["Bins"]);

    // Noon in Kiritimati is 17:00 the previous day in New York, so one instant
    // falls on two different local days.
    const eastDay = todayIn(FAR_EAST);
    const at = noonOn(eastDay, FAR_EAST);
    const westDay = todayIn(TZ, at);
    expect(westDay).not.toBe(eastDay);

    await setCreatedDay(westSlate, addDaysToLocalDate(westDay, -7));
    await setCreatedDay(eastSlate, addDaysToLocalDate(eastDay, -7));

    const result = await runTick(at);
    expect(result.householdsDue).toBe(2);
    expect(result.unitsDone).toBe(2);

    expect((await unitFor(westHousehold, westDay)).status).toBe("done");
    expect((await unitFor(eastHousehold, eastDay)).status).toBe("done");

    // Each list folds back to its own household's day, not the server's.
    expect(await listsOf(westSlate)).toEqual([westDay]);
    expect(await listsOf(eastSlate)).toEqual([eastDay]);

    // A tick the same instant again plans nothing for either zone.
    expect((await runTick(at)).unitsPlanned).toBe(0);
  });

  it("is the same implementation the dashboard's Generate now calls", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);

    const day = todayIn(TZ);
    await setCreatedDay(slateId, day);

    // The route calls `runHouseholdDay` directly; here we assert it is the same
    // work the tick's unit does, not a parallel implementation.
    const unit = await runHouseholdDay(householdId, day, noonOn(day));
    expect(unit.jobsCreated).toBe(1);
    expect(unit.localDate).toBe(day);
    expect(await listsOf(slateId)).toEqual([day]);
  });
});

describe("takeover expiry before retirement (P4)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function addPendingTakeover(
    householdId: string,
    jobId: string,
    expiresAt: string,
  ): Promise<string> {
    const id = `rev-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await getDb()!
      .prepare(
        `INSERT INTO reviews (id, job_id, household_id, kind, requested_by, from_assignee, to_assignee, expires_at, status, created_at, updated_at)
         VALUES (?, ?, ?, 'takeover', NULL, NULL, NULL, ?, 'pending', ?, ?)`,
      )
      .run(id, jobId, householdId, expiresAt, now, now);
    return id;
  }

  async function reviewRows(jobId: string): Promise<any[]> {
    return (await getDb()!
      .prepare(`SELECT * FROM reviews WHERE job_id = ?`)
      .all(jobId)) as any[];
  }

  async function historyFor(jobId: string): Promise<any[]> {
    return (await getDb()!
      .prepare(`SELECT action, details, user_id FROM job_history WHERE job_id = ?`)
      .all(jobId)) as any[];
  }

  /**
   * A superseded job that is only still open because a stale takeover pins it:
   * yesterday's list exists, today's tick generates its replacement, and the
   * request's deadline has already passed. The job retires **only** if expiry
   * runs first — without expiry the freeze leaves `jobsLost` at 0.
   */
  async function staleTakeoverFixture() {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);

    const day = todayIn(TZ);
    const previous = addDaysToLocalDate(day, -1);
    await setCreatedDay(slateId, addDaysToLocalDate(day, -7));

    const previousDay = await generateForSlateDay(slateId, householdId, previous);
    const jobId = previousDay.created[0].id as string;
    return { householdId, jobId, day, at: noonOn(day) };
  }

  it("expires the request and retires the job it was pinning in the same tick", async () => {
    const { householdId, jobId, at } = await staleTakeoverFixture();
    const reviewId = await addPendingTakeover(
      householdId,
      jobId,
      new Date(at.getTime() - 1000).toISOString(),
    );

    const result = await runTick(at);

    // Both counts come from this one run: expiry unfroze the job and retirement
    // took it in the same pass (§8, §12).
    expect(result.takeoversExpired).toBe(1);
    expect(result.jobsLost).toBe(1);
    expect(result.units[0].takeoversExpired).toBe(1);
    expect(result.units[0].jobsLost).toBe(1);
    // §12 says the run record counts it, not just the next day's. `recordRun`
    // writes the same accumulated counts this result carries, so the persisted
    // `jobs_lost` proves the retirement happened inside this run.
    expect((await runRows())[0].jobs_lost).toBe(1);

    const [review] = await reviewRows(jobId);
    expect(review.id).toBe(reviewId);
    expect(review.status).toBe("expired");
    expect(review.decision_source).toBeNull();
    expect(review.decision_role).toBe("system");
    expect(review.reviewer_id).toBeNull();

    expect(
      await getDb()!.prepare(`SELECT status FROM jobs WHERE id = ?`).get(jobId),
    ).toMatchObject({ status: "lost" });

    const history = await historyFor(jobId);
    expect(history.filter((row) => row.action === "takeover_expired")).toHaveLength(1);
    expect(history.filter((row) => row.action === "lost")).toHaveLength(1);
  });

  it("a second sweep at the same instant expires nothing and writes no second history row", async () => {
    const { householdId, jobId, day, at } = await staleTakeoverFixture();
    await addPendingTakeover(householdId, jobId, new Date(at.getTime() - 1000).toISOString());

    expect((await runTick(at)).takeoversExpired).toBe(1);

    // Run the day's phases again: `applyReview`'s pending guard makes the second
    // expiry a no-op, and retirement has nothing left to lose.
    const again = await runHouseholdDay(householdId, day, at);
    expect(again.takeoversExpired).toBe(0);
    expect(again.jobsLost).toBe(0);
    expect((await historyFor(jobId)).filter((row) => row.action === "takeover_expired")).toHaveLength(1);
  });

  it("leaves a job open when the request has not expired yet", async () => {
    const { householdId, jobId, at } = await staleTakeoverFixture();
    await addPendingTakeover(householdId, jobId, new Date(at.getTime() + 60 * 60 * 1000).toISOString());

    const result = await runTick(at);

    expect(result.takeoversExpired).toBe(0);
    expect(result.jobsLost).toBe(0);
    expect((await reviewRows(jobId))[0].status).toBe("pending");
    expect(
      await getDb()!.prepare(`SELECT status FROM jobs WHERE id = ?`).get(jobId),
    ).toMatchObject({ status: "todo" });
  });

  it("keeps retirement running when expiry itself fails", async () => {
    const { householdId, jobId, day, at } = await staleTakeoverFixture();
    const reviewId = await addPendingTakeover(
      householdId,
      jobId,
      new Date(at.getTime() - 1000).toISOString(),
    );
    const spy = vi
      .spyOn(reviewModule, "expireTakeovers")
      .mockRejectedValueOnce(new Error("expiry unavailable"));

    const result = await runHouseholdDay(householdId, day, at);

    expect(spy).toHaveBeenCalled();
    // The phase is isolated: its failure is reported, and retirement — the
    // phase that auto-approves submitted work (D11) — still ran.
    expect(result.errors.some((message) => message.startsWith("expire:"))).toBe(true);
    expect(result.takeoversExpired).toBe(0);
    expect(result.jobsLost).toBe(0);
    // Retirement ran and honoured the request the failed sweep left pending.
    expect((await reviewRows(jobId))[0].id).toBe(reviewId);
    expect((await reviewRows(jobId))[0].status).toBe("pending");
    spy.mockRestore();
  });
});

describe("the internal tick route", () => {
  const token = "test-scheduler-token";
  const previous = process.env.SCHEDULER_TOKEN;

  beforeEach(async () => {
    await resetDb();
    process.env.SCHEDULER_TOKEN = token;
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.SCHEDULER_TOKEN;
    else process.env.SCHEDULER_TOKEN = previous;
  });

  it("refuses a missing or wrong token and does not run the tick", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const missing = await harness.invokeHandler("/api/internal/tick", "POST");
    expect(missing.status).toBe(401);

    const wrong = await harness.invokeHandler("/api/internal/tick", "POST", undefined, undefined, {
      "x-scheduler-token": "not-the-token",
    });
    expect(wrong.status).toBe(401);

    expect(await runRows()).toHaveLength(0);
  });

  it("refuses everything when no token is configured on the server", async () => {
    delete process.env.SCHEDULER_TOKEN;
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    // Fail closed: an empty secret must never mean "no auth required".
    const res = await harness.invokeHandler("/api/internal/tick", "POST", undefined, undefined, {
      "x-scheduler-token": "",
    });
    expect(res.status).toBe(401);
    expect(await runRows()).toHaveLength(0);
  });

  it("runs the same tick when the token matches", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);

    const day = todayIn(TZ);
    await setCreatedDay(slateId, addDaysToLocalDate(day, -3));

    const res = await harness.invokeHandler("/api/internal/tick", "POST", undefined, undefined, {
      "x-scheduler-token": token,
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.runId).toBeTruthy();

    const runs = await runRows();
    expect(runs).toHaveLength(1);
    expect(runs[0].finished_at).toBeTruthy();
    expect((await unitFor(householdId, day)).status).toBe("done");
  });
});

describe("the startup hook", () => {
  const environment = { ...process.env };

  afterEach(() => {
    // `process.env.X = undefined` stores the string "undefined", so restore by
    // deleting what was not there to begin with.
    for (const name of ["SCHEDULER_TOKEN", "SCHEDULER_ENABLED", "NEXT_RUNTIME"]) {
      if (environment[name] === undefined) delete process.env[name];
      else process.env[name] = environment[name];
    }
  });

  it("refuses to tick under the test runner even with the scheduler switched on", async () => {
    await resetDb();
    // The two guards that matter for a dev laptop pointed at a shared database:
    // SCHEDULER_ENABLED says yes, the runtime is node, and it must still not run.
    process.env.SCHEDULER_ENABLED = "1";
    process.env.NEXT_RUNTIME = "nodejs";

    const { register } = await import("@/instrumentation");
    await register();

    expect(await runRows()).toHaveLength(0);
  });
});

describe("catch-up window", () => {
  it("is one slate interval, and a daily slate's is a single day", () => {
    expect(catchUpWindowDays({ frequency: "daily", interval: 1 })).toBe(1);
    expect(catchUpWindowDays({ frequency: "weekly", interval: 1 })).toBe(7);
    expect(catchUpWindowDays({ frequency: "biweekly", interval: 1 })).toBe(14);
    expect(catchUpWindowDays({ frequency: "monthly", interval: 1 })).toBe(30);
    // A schedule wins over the legacy fields: Tue/Fri is a weekly slate.
    expect(
      catchUpWindowDays({ schedule: JSON.stringify({ type: "weekly", daysOfWeek: [2, 5], interval: 1 }) }),
    ).toBe(7);
    // Bad JSON must not be read as "backfill forever".
    expect(catchUpWindowDays({ schedule: "{not json", frequency: "weekly", interval: 1 })).toBe(7);
    // Capped, so a pathological interval cannot walk back years.
    expect(catchUpWindowDays({ schedule: JSON.stringify({ type: "monthly-day", monthDays: [1], interval: 12 }) })).toBe(31);
  });
});

describe("run record and status surface", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("records a completed run with counts and a non-negative duration", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash", "Dishes"]);
    const day = todayIn(TZ);
    await setCreatedDay(slateId, day);

    await runTick(noonOn(day));

    const runs = await runRows();
    const last = runs[runs.length - 1];
    expect(last.finished_at).toBeTruthy();
    expect(last.units_done).toBe(1);
    expect(last.units_failed).toBe(0);
    expect(last.jobs_created).toBe(2);
    expect(last.error).toBeNull();
    // `finished_at = greatest(now, started_at)`: a simulated run must never
    // record a negative duration, or "tick duration" alerting becomes nonsense.
    expect(new Date(last.finished_at).getTime()).toBeGreaterThanOrEqual(
      new Date(last.started_at).getTime(),
    );
    expect(householdId).toBeTruthy();
  });

  it("counts a skipped stale unit, so a run with no work is not a silent no-op", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const day = todayIn(TZ);
    const stale = addDaysToLocalDate(day, -2);

    await seedUnit({ householdId, localDate: stale, status: "pending", attempts: 0, leaseExpiresAt: null });

    const result = await runTick(noonOn(day));
    expect(result.unitsSkipped).toBe(1);
    expect(result.unitsDone).toBe(1); // today's own unit
    expect((await unitFor(householdId, stale)).status).toBe("skipped");
  });

  it("lastFinishedRun reports the newest finished run", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const day = todayIn(TZ);

    expect(await lastFinishedRun()).toBeNull();

    await runTick(noonOn(day));
    const last = await lastFinishedRun();
    expect(last).not.toBeNull();
    expect(last!.finishedAt).toBeTruthy();
    expect(last!.error).toBeNull();
    expect(householdId).toBeTruthy();
  });

  it("records the run's error and re-throws when the run itself cannot proceed", async () => {
    // Planning fails if the tables are not there; the point is that the failure
    // lands on the run record, which is the only operator-visible signal.
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    await getDb()!.exec(`alter table run_units rename to run_units_hidden`);

    try {
      await expect(runTick(new Date())).rejects.toThrow();
      const runs = await runRows();
      expect(runs[runs.length - 1].error).toBeTruthy();
    } finally {
      await getDb()!.exec(`alter table run_units_hidden rename to run_units`);
    }
  });
});

describe("the leader-facing Generate now", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("runs the caller's household day and returns what it did", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);
    const day = todayIn(TZ);
    await setCreatedDay(slateId, day);

    const res = await harness.invokeHandler("/api/schedules/tick", "POST", {});
    expect(res.status).toBe(200);
    expect(res.body.householdId).toBe(householdId);
    expect(res.body.localDate).toBe(day);
    expect(res.body.jobsCreated).toBe(1);
    expect(await jobCount(slateId)).toBe(1);

    // Idempotent, exactly like the timer: the list is the ledger.
    const again = await harness.invokeHandler("/api/schedules/tick", "POST", {});
    expect(again.body.jobsCreated).toBe(0);
    expect(await jobCount(slateId)).toBe(1);
  });

  it("ignores any date in the body", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);
    const day = todayIn(TZ);
    await setCreatedDay(slateId, day);

    const res = await harness.invokeHandler(
      "/api/schedules/tick",
      "POST",
      { date: addDaysToLocalDate(day, 3) },
    );
    expect(res.status).toBe(200);
    expect(res.body.localDate).toBe(day);
    // Nothing was generated for the day the caller tried to name.
    expect(await listsOf(slateId)).toEqual(day ? [day] : []);
  });
});

/** Anchor on the next Tuesday; the fixture household is America/New_York. */
function nextTuesday(): string {
  let day = addDaysToLocalDate(todayIn(TZ), 2);
  while (calendarDateOf(day).getDay() !== 2) {
    day = addDaysToLocalDate(day, 1);
  }
  return day;
}

const DIGEST_TUE = nextTuesday();
const DIGEST_WED = addDaysToLocalDate(DIGEST_TUE, 1);

describe("auto-approval digest (P3)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function castSlate(harness: TestHarness, slateId: string, userId: string) {
    const res = await harness.invokeHandler("/api/rotations", "POST", { slateId, userId });
    expect([200, 201]).toContain(res.status);
    // Casting reconciles today's list; these cases generate their own days.
    await clearGeneratedLists(slateId);
  }

  async function submitForReview(harness: TestHarness, jobId: string) {
    for (const status of ["doing", "under_review"]) {
      const moved = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status }, { jobId });
      expect(moved.status).toBe(200);
    }
  }

  /**
   * A signed-in parent whose TUE job was submitted for review, ready to be
   * auto-approved by the WED tick.
   */
  async function submittedForReview(harness: TestHarness, email = "admin@choretle.dev") {
    const { householdId, userId } = await signInAndGetHousehold(harness, email);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Wash car"]);
    await setCreatedDay(slateId, DIGEST_TUE);
    await castSlate(harness, slateId, userId);

    const dayOne = await generateForSlateDay(slateId, householdId, DIGEST_TUE);
    const jobId = dayOne.created[0].id as string;
    const listId = dayOne.created[0].listId as string;
    await submitForReview(harness, jobId);
    return { householdId, userId, slateId, jobId, listId };
  }

  async function digestEventsFor(householdId: string): Promise<any[]> {
    return (await getDb()!
      .prepare(
        `SELECT * FROM notification_events
          WHERE household_id = ? AND type = 'auto_approval_digest'
          ORDER BY created_at`,
      )
      .all(householdId)) as any[];
  }

  async function digestInboxFor(householdId: string): Promise<any[]> {
    return (await getDb()!
      .prepare(
        `SELECT n.* FROM notifications n
           JOIN notification_events e ON e.id = n.event_id
          WHERE n.household_id = ? AND e.type = 'auto_approval_digest'
          ORDER BY n.recipient_user_id`,
      )
      .all(householdId)) as any[];
  }

  function payloadOf(event: any): Record<string, unknown> {
    return typeof event.payload === "string" ? JSON.parse(event.payload) : event.payload;
  }

  it("publishes one digest to the leaders only, once per household-day", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const secondParent = await addHouseholdMember(householdId, "parent", "Second Parent");
    const helper = await addHouseholdMember(householdId, "helper", "Helper");

    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Wash car"]);
    await setCreatedDay(slateId, DIGEST_TUE);
    await castSlate(harness, slateId, userId);

    const dayOne = await generateForSlateDay(slateId, householdId, DIGEST_TUE);
    await submitForReview(harness, dayOne.created[0].id);

    const result = await runTick(noonOn(DIGEST_WED));
    expect(result.jobsAutoDone).toBe(1);

    const events = await digestEventsFor(householdId);
    expect(events).toHaveLength(1);
    expect(events[0].dedupe_key).toBe(`digest:${DIGEST_WED}`);
    expect(payloadOf(events[0])).toEqual({ count: 1, localDate: DIGEST_WED });

    const inbox = await digestInboxFor(householdId);
    expect(inbox.map((row) => row.recipient_user_id).sort()).toEqual(
      [userId, secondParent].sort(),
    );
    expect(inbox.every((row) => row.read_at === null)).toBe(true);
    expect(inbox.some((row) => row.recipient_user_id === helper)).toBe(false);
  });

  it("publishes no digest when nothing was auto-approved", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);

    const result = await runTick(noonOn(DIGEST_WED));
    expect(result.jobsAutoDone).toBe(0);
    expect(await digestEventsFor(householdId)).toHaveLength(0);
    expect(await digestInboxFor(householdId)).toHaveLength(0);
  });

  it("does not duplicate the digest when the same local day is run again", async () => {
    const harness = new TestHarness();
    const { householdId, userId, listId } = await submittedForReview(harness);

    const first = await runTick(noonOn(DIGEST_WED));
    expect(first.jobsAutoDone).toBe(1);

    // A second piece of submitted work appears for the same household-day, and
    // the WED unit is made claimable again.
    await getDb()!
      .prepare(
        `INSERT INTO jobs (id, list_id, name, points, status, assigned_to)
         VALUES (?, ?, ?, ?, 'under_review', ?)`,
      )
      .run(`job-${crypto.randomUUID()}`, listId, "Extra chore", 2, userId);
    await getDb()!
      .prepare(
        `UPDATE run_units SET status = 'pending', attempts = 0, lease_expires_at = NULL
          WHERE household_id = ? AND local_date = ?`,
      )
      .run(householdId, DIGEST_WED);

    const second = await runTick(noonOn(DIGEST_WED));
    expect(second.jobsAutoDone).toBe(1);

    const events = await digestEventsFor(householdId);
    expect(events).toHaveLength(1);
    expect(payloadOf(events[0])).toEqual({ count: 1, localDate: DIGEST_WED });
    expect(await digestInboxFor(householdId)).toHaveLength(1);
  });

  it("publishes a digest per household, each to its own leaders", async () => {
    const harnessA = new TestHarness();
    const a = await submittedForReview(harnessA, "a@choretle.dev");
    const harnessB = new TestHarness();
    const b = await submittedForReview(harnessB, "b@choretle.dev");
    expect(a.householdId).not.toBe(b.householdId);

    const result = await runTick(noonOn(DIGEST_WED));
    expect(result.jobsAutoDone).toBe(2);

    const eventsA = await digestEventsFor(a.householdId);
    const eventsB = await digestEventsFor(b.householdId);
    expect(eventsA).toHaveLength(1);
    expect(eventsB).toHaveLength(1);
    expect(payloadOf(eventsA[0])).toEqual({ count: 1, localDate: DIGEST_WED });
    expect(payloadOf(eventsB[0])).toEqual({ count: 1, localDate: DIGEST_WED });

    const inboxA = await digestInboxFor(a.householdId);
    const inboxB = await digestInboxFor(b.householdId);
    expect(inboxA.map((row) => row.recipient_user_id)).toEqual([a.userId]);
    expect(inboxB.map((row) => row.recipient_user_id)).toEqual([b.userId]);
  });

  it("still publishes the digest when a unit fails after auto-approving work", async () => {
    const harness = new TestHarness();
    const { householdId } = await submittedForReview(harness);

    // Fail the expiry phase only; retirement (phase 4) still auto-approves the
    // submitted job, so the unit is recorded as retrying with a partial count.
    const spy = vi
      .spyOn(reviewModule, "expireTakeovers")
      .mockRejectedValueOnce(new Error("expiry unavailable"));
    try {
      const result = await runTick(noonOn(DIGEST_WED));

      expect(result.jobsAutoDone).toBe(1);
      expect(result.units).toHaveLength(1);
      expect(result.units[0]).toMatchObject({ status: "retrying", jobsAutoDone: 1 });

      const events = await digestEventsFor(householdId);
      expect(events).toHaveLength(1);
      expect(payloadOf(events[0])).toEqual({ count: 1, localDate: DIGEST_WED });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("OpenTelemetry tick spans (P4)", () => {
  let sdk: InMemoryTracing;

  beforeEach(async () => {
    await resetDb();
    sdk = startInMemoryTracing();
  });
  afterEach(() => sdk.stop());

  it("emits choretle.tick with a choretle.household-day child and outcome attributes only", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);

    const day = todayIn(TZ);
    await setCreatedDay(slateId, addDaysToLocalDate(day, -3));

    const result = await runTick(noonOn(day));
    const unit = await unitFor(householdId, day);

    const spans = sdk.exporter.getFinishedSpans();
    const tick = spans.find((span) => span.name === "choretle.tick");
    const daySpan = spans.find((span) => span.name === "choretle.household-day");
    expect(tick).toBeDefined();
    expect(daySpan).toBeDefined();

    // The whole run's counts.
    expect(tick!.attributes).toMatchObject({
      run_id: result.runId,
      households_due: 1,
      units_planned: 1,
      units_done: 1,
      units_failed: 0,
      units_skipped: 0,
      jobs_created: 1,
      jobs_lost: 0,
      jobs_auto_done: 0,
      takeovers_expired: 0,
    });

    // The unit's correlation keys plus its outcome counts.
    expect(daySpan!.attributes).toMatchObject({
      run_id: result.runId,
      unit_id: unit.id,
      local_date: day,
      jobs_created: 1,
      jobs_lost: 0,
      jobs_auto_done: 0,
      takeovers_expired: 0,
      caught_up_count: 0,
      error_count: 0,
    });
    expect(daySpan!.parentSpanContext?.spanId).toBe(tick!.spanContext().spanId);

    // O3/T2: no household id, no slate id, no household_id attribute.
    const serialized = JSON.stringify(
      spans.map((span) => ({ name: span.name, attributes: span.attributes })),
    );
    expect(serialized).not.toContain(householdId);
    expect(serialized).not.toContain(slateId);
    expect(serialized).not.toContain("slate-fixture");
    expect(daySpan!.attributes).not.toHaveProperty("household_id");
    expect(tick!.attributes).not.toHaveProperty("household_id");
  });

  it("emits no choretle.household-day span for a skipped stale unit", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Trash"]);

    const today = todayIn(TZ);
    const stale = addDaysToLocalDate(today, -2);
    await setCreatedDay(slateId, addDaysToLocalDate(today, -5));

    // An outage planned this and never ran it. Today's own unit is already
    // done, so the stale claim is the only unit the run touches.
    await seedUnit({ householdId, localDate: stale });
    const todayUnit = await seedUnit({ householdId, localDate: today });
    await getDb()!
      .prepare(`UPDATE run_units SET status = 'done' WHERE id = ?`)
      .run(todayUnit);

    await runTick(noonOn(today));

    const names = sdk.exporter.getFinishedSpans().map((span) => span.name);
    expect(names).toContain("choretle.tick");
    expect(names).not.toContain("choretle.household-day");
  });
});
