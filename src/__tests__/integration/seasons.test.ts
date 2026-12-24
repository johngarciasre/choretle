/**
 * P3 integration: `/api/seasons` and `/api/seasons/[id]` through the real
 * handlers. Periods, results and ledger rows are seeded directly with pinned
 * day keys; nothing reads the machine clock.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { startOfLocalDay } from "@/lib/schedule";
import { TestHarness } from "./harness";
import { addHouseholdMember, signInAndGetHousehold } from "./fixtures";

const TZ = "America/New_York"; // signInAndGetHousehold pins this zone
const SEASON_START = "2026-03-02";
const SEASON_END = "2026-03-15";

function dayStartIso(localDate: string): string {
  return startOfLocalDay(localDate, TZ).toISOString();
}

async function clearPeriods(householdId: string): Promise<void> {
  await getDb()!
    .prepare(`DELETE FROM award_results WHERE household_id = ?`)
    .run(householdId);
  await getDb()!
    .prepare(`DELETE FROM award_periods WHERE household_id = ?`)
    .run(householdId);
}

async function seedPeriod(
  householdId: string,
  {
    id = `ap-${crypto.randomUUID()}`,
    seasonIndex = 1,
    startsOn = SEASON_START,
    endsOn = SEASON_END,
    closedAt = null as string | null,
  } = {},
): Promise<string> {
  await getDb()!
    .prepare(
      `INSERT INTO award_periods (id, household_id, season_index, starts_on, ends_on, closed_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(id, householdId, seasonIndex, startsOn, endsOn, closedAt);
  return id;
}

async function seedLedger(
  householdId: string,
  userId: string,
  kind: string,
  points: number,
  createdAt = dayStartIso("2026-03-05"),
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO points_ledger (id, household_id, user_id, kind, points, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(`pl-${crypto.randomUUID()}`, householdId, userId, kind, points, createdAt);
}

async function seedResult(
  householdId: string,
  periodId: string,
  userId: string,
  award: string,
  netPoints: number,
  tasksCompleted: number,
  rank: number | null,
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO award_results
         (id, period_id, household_id, user_id, net_points, tasks_completed, rank, award)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `ar-${crypto.randomUUID()}`,
      periodId,
      householdId,
      userId,
      netPoints,
      tasksCompleted,
      rank,
      award,
    );
}

function seasons(harness: TestHarness) {
  return harness.invokeHandler("/api/seasons", "GET");
}

function ceremony(harness: TestHarness, id: string) {
  return harness.invokeHandler("/api/seasons/[id]", "GET", undefined, { id });
}

beforeEach(async () => {
  await resetDb();
});

describe("/api/seasons", () => {
  it("is 401 without a session", async () => {
    expect((await seasons(new TestHarness())).status).toBe(401);
  });

  it("returns enabled:false when points are off", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET points_enabled = false WHERE household_id = ?`)
      .run(householdId);

    const res = await seasons(harness);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: false });
  });

  it("returns enabled:false when the leaderboard is off", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET leaderboard_enabled = false WHERE household_id = ?`)
      .run(householdId);

    expect((await seasons(harness)).body).toEqual({ enabled: false });
  });

  it("returns enabled:false when awards are off", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET awards_enabled = false WHERE household_id = ?`)
      .run(householdId);

    expect((await seasons(harness)).body).toEqual({ enabled: false });
  });

  it("returns the open season's live standings and closed history", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await clearPeriods(householdId);

    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const openId = await seedPeriod(householdId, { id: "ap-open-season" });
    await seedPeriod(householdId, {
      id: "ap-past-season",
      seasonIndex: 0,
      startsOn: "2026-02-16",
      endsOn: "2026-03-01",
      closedAt: "2026-03-02T00:00:00.000Z",
    });
    await seedResult(householdId, "ap-past-season", userId, "champion", 40, 4, 1);

    await seedLedger(householdId, userId, "work", 10);
    await seedLedger(householdId, userId, "work", 5);
    await seedLedger(householdId, userId, "loss_penalty", -3);
    await seedLedger(householdId, bobId, "work", 7);

    const res = await seasons(harness);
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.current.period.id).toBe(openId);
    expect(res.body.current.standings.map((row: any) => row.userId)).toEqual([userId, bobId]);
    expect(res.body.current.standings[0]).toMatchObject({
      netPoints: 12,
      tasksCompleted: 2,
      rank: 1,
    });
    expect(res.body.past.map((row: any) => row.id)).toEqual(["ap-past-season"]);
    expect(res.body.past[0].championName).toBeTruthy();
  });
});

describe("/api/seasons/[id]", () => {
  it("returns the podium, unicorn and participation for a closed period", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await clearPeriods(householdId);

    const parentId = await addHouseholdMember(householdId, "parent", "Parent B");
    const childId = await addHouseholdMember(householdId, "child", "Child C");
    const periodId = await seedPeriod(householdId, {
      id: "ap-ceremony",
      closedAt: "2026-03-16T00:00:00.000Z",
    });

    await seedResult(householdId, periodId, userId, "champion", 40, 10, 1);
    await seedResult(householdId, periodId, parentId, "runner_up", 30, 8, 2);
    await seedResult(householdId, periodId, childId, "third_place", 20, 6, 3);
    await seedResult(householdId, periodId, parentId, "unicorn", 30, 8, null);
    await seedResult(householdId, periodId, userId, "participation", 40, 10, null);
    await seedResult(householdId, periodId, parentId, "participation", 30, 8, null);
    await seedResult(householdId, periodId, childId, "participation", 20, 6, null);

    const res = await ceremony(harness, periodId);
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.season.championName).toBeTruthy();
    expect(res.body.podium.map((row: any) => row.userId)).toEqual([userId, parentId, childId]);
    expect(res.body.unicorn.userId).toBe(parentId);
    expect(res.body.participation).toHaveLength(3);
    expect(res.body.participation.map((row: any) => row.userId)).toEqual([
      userId,
      parentId,
      childId,
    ]);
  });

  it("returns enabled:false when the gate is off, even for a missing id", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET awards_enabled = false WHERE household_id = ?`)
      .run(householdId);

    const res = await ceremony(harness, "ap-anything");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: false });
  });

  it("is 404 for an open period, an unknown id, and another household's period", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await clearPeriods(householdId);
    const openId = await seedPeriod(householdId, { id: "ap-still-open" });

    expect((await ceremony(harness, openId)).status).toBe(404);
    expect((await ceremony(harness, "ap-does-not-exist")).status).toBe(404);

    const otherHarness = new TestHarness();
    const { householdId: otherHouseholdId } = await signInAndGetHousehold(
      otherHarness,
      "other-seasons@choretle.dev",
    );
    const otherPeriodId = await seedPeriod(otherHouseholdId, {
      id: "ap-other-household",
      closedAt: "2026-03-16T00:00:00.000Z",
    });
    expect((await ceremony(harness, otherPeriodId)).status).toBe(404);
  });

  it("is 401 without a session", async () => {
    expect((await ceremony(new TestHarness(), "ap-anything")).status).toBe(401);
  });
});
