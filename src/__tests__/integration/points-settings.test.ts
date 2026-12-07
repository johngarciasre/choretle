/**
 * P4a: household points settings and the destructive points-off reset.
 *
 * The switch route is leader-only, validates every rate inside the DB checks,
 * keeps the negative-balance parent and its two sub-switches consistent, and —
 * when points are turned off — deletes the ledger and resets every total in the
 * same transaction while leaving the configuration alone.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { TestHarness } from "./harness";
import { addHouseholdMember, signInAndGetHousehold, signInAsChild } from "./fixtures";
import { DEFAULT_POINTS_SETTINGS } from "@/lib/points/settings";

function settingsUrl(): string {
  return "/api/household/[householdId]/points-settings";
}

async function getSettings(harness: TestHarness, householdId: string) {
  return harness.invokeHandler(settingsUrl(), "GET", undefined, { householdId });
}

async function putSettings(harness: TestHarness, householdId: string, body: any) {
  return harness.invokeHandler(settingsUrl(), "PUT", body, { householdId });
}

async function storedSettings(householdId: string): Promise<any> {
  return await getDb()!
    .prepare(`SELECT * FROM household_points_settings WHERE household_id = ?`)
    .get(householdId);
}

describe("points settings route", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("returns the launch defaults when the household has no stored row", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    await getDb()!.prepare(`DELETE FROM household_points_settings WHERE household_id = ?`).run(householdId);

    const res = await getSettings(leader, householdId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(DEFAULT_POINTS_SETTINGS);
  });

  it("round-trips every switch and rate", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);

    const update = {
      pointsEnabled: false,
      leaderboardEnabled: false,
      feesEnabled: false,
      penaltiesEnabled: false,
      boostEnabled: false,
      negativeBalanceEnabled: true,
      negativeFromUndos: true,
      negativeFromLost: true,
      uncompletionPenaltyEnabled: false,
      fullForgivenessEnabled: true,
      assignmentFeePct: 0,
      verificationFeePct: 100,
      lossPenaltyPct: 40,
      uncompletionWorkerPenaltyPct: 60,
      falseVerificationPenaltyPct: 90,
      selfAssignLossExtraPoints: 4,
      awardsEnabled: false,
      unicornEnabled: false,
      couponsEnabled: false,
      seasonLengthWeeks: 3,
    };
    // Turning points off is destructive, so this write names that it is intended.
    const put = await putSettings(leader, householdId, { ...update, confirmPointsOff: true });
    expect(put.status).toBe(200);

    const res = await getSettings(leader, householdId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(update);
  });

  it("refuses a child session with 403", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid } = await signInAsChild(householdId);

    expect((await getSettings(kid, householdId)).status).toBe(403);
    expect((await putSettings(kid, householdId, { feesEnabled: false })).status).toBe(403);
  });

  it("refuses another household (403) and does not let it read or write", async () => {
    const leader = new TestHarness();
    await signInAndGetHousehold(leader);
    const other = new TestHarness();
    const { householdId: otherHousehold } = await signInAndGetHousehold(
      other,
      "other-settings@choretle.dev",
    );

    expect((await getSettings(leader, otherHousehold)).status).toBe(403);
    expect((await putSettings(leader, otherHousehold, { feesEnabled: false })).status).toBe(403);
  });

  it("rejects an out-of-range or non-integer rate with 400", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);

    expect((await putSettings(leader, householdId, { assignmentFeePct: 101 })).status).toBe(400);
    expect((await putSettings(leader, householdId, { verificationFeePct: -1 })).status).toBe(400);
    expect((await putSettings(leader, householdId, { lossPenaltyPct: 12.5 })).status).toBe(400);
    expect((await putSettings(leader, householdId, { selfAssignLossExtraPoints: -1 })).status).toBe(400);
    expect((await putSettings(leader, householdId, { selfAssignLossExtraPoints: 1.5 })).status).toBe(400);
    expect((await putSettings(leader, householdId, { feesEnabled: "yes" })).status).toBe(400);
    expect((await putSettings(leader, householdId, { awardsEnabled: "yes" })).status).toBe(400);
    expect((await putSettings(leader, householdId, { unicornEnabled: 1 })).status).toBe(400);
    expect((await putSettings(leader, householdId, { couponsEnabled: null })).status).toBe(400);
    expect((await putSettings(leader, householdId, { seasonLengthWeeks: 0 })).status).toBe(400);
    expect((await putSettings(leader, householdId, { seasonLengthWeeks: 1.5 })).status).toBe(400);
    expect((await putSettings(leader, householdId, { seasonLengthWeeks: -1 })).status).toBe(400);
    expect((await putSettings(leader, householdId, { nonsense: true })).status).toBe(400);
  });

  it("auto-offs the parent when both sub-switches are turned off", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);

    const res = await putSettings(leader, householdId, {
      negativeFromUndos: false,
      negativeFromLost: false,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      negativeBalanceEnabled: false,
      negativeFromUndos: false,
      negativeFromLost: false,
    });
    expect(await storedSettings(householdId)).toMatchObject({
      negative_balance_enabled: false,
      negative_from_undos: false,
      negative_from_lost: false,
    });
  });

  it("auto-ons both sub-switches when the parent is turned on while both are off", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);

    // First turn everything off so the stored subs are false with the parent off.
    expect(
      (await putSettings(leader, householdId, {
        negativeFromUndos: false,
        negativeFromLost: false,
      })).status,
    ).toBe(200);

    const res = await putSettings(leader, householdId, { negativeBalanceEnabled: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      negativeBalanceEnabled: true,
      negativeFromUndos: true,
      negativeFromLost: true,
    });
  });

  it("reports the leaderboard effective while points are off and keeps the stored choice", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);

    // Stored leaderboard defaults on; turning points off must hide it, not erase it.
    expect((await getSettings(leader, householdId)).body.leaderboardEnabled).toBe(true);
    const off = await putSettings(leader, householdId, {
      pointsEnabled: false,
      confirmPointsOff: true,
    });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ pointsEnabled: false, leaderboardEnabled: false });
    expect((await getSettings(leader, householdId)).body.leaderboardEnabled).toBe(false);
    expect(await storedSettings(householdId)).toMatchObject({
      points_enabled: false,
      leaderboard_enabled: true,
    });

    // Re-enabling points alone must not persist the folded `false`.
    const on = await putSettings(leader, householdId, { pointsEnabled: true });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ pointsEnabled: true, leaderboardEnabled: true });
    expect((await getSettings(leader, householdId)).body.leaderboardEnabled).toBe(true);
    expect(await storedSettings(householdId)).toMatchObject({ leaderboard_enabled: true });
  });

  it("keeps a stored leaderboard-off choice through points off and on when the key is omitted", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);

    // The leader really turned the leaderboard off while points were on.
    expect((await putSettings(leader, householdId, { leaderboardEnabled: false })).status).toBe(200);
    expect(await storedSettings(householdId)).toMatchObject({ leaderboard_enabled: false });

    // Points off, then on, without sending a leaderboard key — as the form does
    // because the GET value while off is the folded `false` and cannot be told
    // apart from a stored `false`.
    expect(
      (await putSettings(leader, householdId, {
        pointsEnabled: false,
        confirmPointsOff: true,
      })).status,
    ).toBe(200);
    expect(await storedSettings(householdId)).toMatchObject({
      points_enabled: false,
      leaderboard_enabled: false,
    });

    const on = await putSettings(leader, householdId, { pointsEnabled: true });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ pointsEnabled: true, leaderboardEnabled: false });
    expect((await getSettings(leader, householdId)).body.leaderboardEnabled).toBe(false);
    expect(await storedSettings(householdId)).toMatchObject({
      points_enabled: true,
      leaderboard_enabled: false,
    });
  });

  it("turning the parent off keeps the sub-switches' stored state", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);

    expect(
      (await putSettings(leader, householdId, {
        negativeFromUndos: false,
        negativeFromLost: true,
      })).status,
    ).toBe(200);

    const res = await putSettings(leader, householdId, { negativeBalanceEnabled: false });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      negativeBalanceEnabled: false,
      negativeFromUndos: false,
      negativeFromLost: true,
    });
  });
});

describe("turning points off is destructive", () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function seedEconomy(householdId: string): Promise<{ childId: string; jobId: string }> {
    const db = getDb()!;
    const childId = await addHouseholdMember(householdId, "child", "Worker");
    const { createListFixture } = await import("./fixtures");
    const listId = await createListFixture(householdId);
    const jobId = `job-settings-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO jobs (id, list_id, name, points, points_base, points_adjustment,
                           points_bonus_pct, status, assigned_to, assigned_by, created_at, updated_at)
         VALUES (?, ?, 'Priced chore', 13, 10, 2, 5, 'done', ?, ?, ?, ?)`,
      )
      .run(jobId, listId, childId, childId, now, now);
    // Worker has 3 points in the ledger; a second member carries a different total.
    await db
      .prepare(
        `INSERT INTO points_ledger (id, household_id, user_id, job_id, kind, points)
         VALUES (?, ?, ?, ?, 'work', 3)`,
      )
      .run(`pl-${crypto.randomUUID()}`, householdId, childId, jobId);
    await db
      .prepare(`UPDATE memberships SET points_total = 3 WHERE user_id = ? AND household_id = ?`)
      .run(childId, householdId);
    // Configuration that must survive the reset.
    const taskId = `task-${crypto.randomUUID()}`;
    await db
      .prepare(
        `INSERT INTO tasks (id, household_id, name, points, created_at, updated_at)
         VALUES (?, ?, 'Config task', 7, ?, ?)`,
      )
      .run(taskId, householdId, now, now);
    const slateTaskId = `stask-${crypto.randomUUID()}`;
    await db
      .prepare(
        `INSERT INTO slate_tasks (id, slate_id, task_id, points_override, "order")
         VALUES (?, ?, ?, 9, 0)`,
      )
      .run(slateTaskId, `slate-${crypto.randomUUID()}`, taskId);
    await db
      .prepare(
        `INSERT INTO slate_task_user_adjustments (slate_task_id, user_id, adjustment)
         VALUES (?, ?, 2)`,
      )
      .run(slateTaskId, childId);
    await db
      .prepare(`UPDATE memberships SET points_bonus_pct = 5 WHERE user_id = ? AND household_id = ?`)
      .run(childId, householdId);
    return { childId, jobId };
  }

  it("refuses without confirmation and deletes nothing", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { childId } = await seedEconomy(householdId);

    const res = await putSettings(leader, householdId, { pointsEnabled: false });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(
      "Turning points off deletes the household's points history; confirm to continue.",
    );

    const ledger = await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM points_ledger WHERE household_id = ?`)
      .get(householdId) as any;
    expect(ledger.n).toBe(1);
    expect((await getDb()!
      .prepare(`SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`)
      .get(childId, householdId)) as any).toMatchObject({ points_total: 3 });
  });

  it("deletes the ledger and resets totals, keeping configuration", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { childId, jobId } = await seedEconomy(householdId);

    const res = await putSettings(leader, householdId, {
      pointsEnabled: false,
      confirmPointsOff: true,
    });
    expect(res.status).toBe(200);
    expect(res.body.pointsEnabled).toBe(false);

    expect(
      (await getDb()!
        .prepare(`SELECT count(*)::int AS n FROM points_ledger WHERE household_id = ?`)
        .get(householdId)) as any,
    ).toMatchObject({ n: 0 });
    const totals = (await getDb()!
      .prepare(`SELECT points_total FROM memberships WHERE household_id = ?`)
      .all(householdId)) as any[];
    expect(totals.length).toBeGreaterThan(0);
    expect(totals.every((row) => row.points_total === 0)).toBe(true);
    // Settings and configuration survive.
    expect(await storedSettings(householdId)).toMatchObject({ points_enabled: false, assignment_fee_pct: 25 });
    expect((await getDb()!
      .prepare(`SELECT points FROM tasks WHERE household_id = ?`)
      .all(householdId))).toEqual([{ points: 7 }]);
    expect((await getDb()!
      .prepare(`SELECT points_override FROM slate_tasks WHERE task_id IN (SELECT id FROM tasks WHERE household_id = ?)`)
      .all(householdId))).toEqual([{ points_override: 9 }]);
    expect((await getDb()!
      .prepare(`SELECT adjustment FROM slate_task_user_adjustments WHERE user_id = ?`)
      .all(childId))).toEqual([{ adjustment: 2 }]);
    expect((await getDb()!
      .prepare(`SELECT points_bonus_pct FROM memberships WHERE user_id = ?`)
      .all(childId))).toEqual([{ points_bonus_pct: 5 }]);
    expect((await getDb()!
      .prepare(`SELECT points_base, points_adjustment, points_bonus_pct, points FROM jobs WHERE id = ?`)
      .get(jobId))).toMatchObject({
      points_base: 10,
      points_adjustment: 2,
      points_bonus_pct: 5,
      points: 13,
    });
  });

  it("deletes ledger links before the ledger when points are turned off", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { childId, jobId } = await seedEconomy(householdId);
    const db = getDb()!;

    const work = (await db
      .prepare(`SELECT id FROM points_ledger WHERE household_id = ? AND kind = 'work'`)
      .get(householdId)) as any;
    // One reversal with a single backref, and an amnesty covering two debits
    // with one-to-many links.
    await db
      .prepare(
        `INSERT INTO points_ledger
           (id, household_id, user_id, job_id, kind, points, cycle, previous_transaction_id)
         VALUES ('pl-rev-link', ?, ?, ?, 'work_reversal', -3, 0, ?)`,
      )
      .run(householdId, childId, jobId, work.id);
    await db
      .prepare(
        `INSERT INTO points_ledger (id, household_id, user_id, kind, points, covered_by, covered_points)
         VALUES ('pl-debit-link-a', ?, ?, 'loss_penalty', -2, 'pl-amnesty-link', 2),
                ('pl-debit-link-b', ?, ?, 'loss_penalty', -2, 'pl-amnesty-link', 2)`,
      )
      .run(householdId, childId, householdId, childId);
    await db
      .prepare(
        `INSERT INTO points_ledger (id, household_id, user_id, kind, points)
         VALUES ('pl-amnesty-link', ?, ?, 'amnesty', 4)`,
      )
      .run(householdId, childId);
    await db
      .prepare(
        `INSERT INTO points_ledger_links (from_id, to_id, relation)
         VALUES ('pl-amnesty-link', 'pl-debit-link-a', 'amnesty'),
                ('pl-amnesty-link', 'pl-debit-link-b', 'amnesty')`,
      )
      .run();

    const off = await putSettings(leader, householdId, {
      pointsEnabled: false,
      confirmPointsOff: true,
    });
    expect(off.status).toBe(200);

    expect(
      (await db.prepare(`SELECT count(*)::int AS n FROM points_ledger WHERE household_id = ?`).get(householdId)) as any,
    ).toMatchObject({ n: 0 });
    // Owner read: if the reset left orphans in either direction this is not 0.
    expect(
      (await db.prepare(`SELECT count(*)::int AS n FROM points_ledger_links`).get()) as any,
    ).toMatchObject({ n: 0 });
    expect(
      ((await db.prepare(`SELECT points_total FROM memberships WHERE household_id = ?`).all(householdId)) as any[])
        .every((row) => row.points_total === 0),
    ).toBe(true);

    // The configuration survives.
    expect(
      (await db.prepare(`SELECT points FROM tasks WHERE household_id = ?`).all(householdId)) as any[],
    ).toEqual([{ points: 7 }]);
    expect(
      (await db
        .prepare(`SELECT adjustment FROM slate_task_user_adjustments WHERE user_id = ?`)
        .all(childId)) as any[],
    ).toEqual([{ adjustment: 2 }]);
    expect(
      (await db.prepare(`SELECT points_bonus_pct FROM memberships WHERE user_id = ?`).get(childId)) as any,
    ).toMatchObject({ points_bonus_pct: 5 });
    expect(
      (await db
        .prepare(`SELECT points_base, points_adjustment, points_bonus_pct, points FROM jobs WHERE id = ?`)
        .get(jobId)) as any,
    ).toMatchObject({ points_base: 10, points_adjustment: 2, points_bonus_pct: 5, points: 13 });

    // Re-enable and re-create the same deterministic ids: the old link rows
    // must not still hold their primary key.
    expect((await putSettings(leader, householdId, { pointsEnabled: true })).status).toBe(200);
    await db
      .prepare(
        `INSERT INTO points_ledger (id, household_id, user_id, kind, points)
         VALUES ('pl-amnesty-link', ?, ?, 'amnesty', 2),
                ('pl-debit-link-a', ?, ?, 'loss_penalty', -2)`,
      )
      .run(householdId, childId, householdId, childId);
    await db
      .prepare(
        `INSERT INTO points_ledger_links (from_id, to_id, relation)
         VALUES ('pl-amnesty-link', 'pl-debit-link-a', 'amnesty')`,
      )
      .run();
    expect(
      (await db.prepare(`SELECT count(*)::int AS n FROM points_ledger_links`).get()) as any,
    ).toMatchObject({ n: 1 });
  });

  it("re-enabling starts everyone at zero and the ledger sum stays zero", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { childId } = await seedEconomy(householdId);

    expect(
      (await putSettings(leader, householdId, {
        pointsEnabled: false,
        confirmPointsOff: true,
      })).status,
    ).toBe(200);

    const reenable = await putSettings(leader, householdId, { pointsEnabled: true });
    expect(reenable.status).toBe(200);
    expect(reenable.body.pointsEnabled).toBe(true);

    expect(
      (await getDb()!
        .prepare(`SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`)
        .get(childId, householdId)) as any,
    ).toMatchObject({ points_total: 0 });
    const rows = (await getDb()!
      .prepare(
        `SELECT m.user_id, m.points_total,
                coalesce(sum(pl.points), 0)::int AS ledger_sum
           FROM memberships m
           LEFT JOIN points_ledger pl
             ON pl.user_id = m.user_id AND pl.household_id = m.household_id
          WHERE m.household_id = ?
          GROUP BY m.user_id, m.points_total`,
      )
      .all(householdId)) as any[];
    for (const row of rows) expect(row.ledger_sum).toBe(0);
  });
});
