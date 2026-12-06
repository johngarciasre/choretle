/**
 * P3: standings reads. Every day key and instant is pinned (2026-03), never
 * read from the machine clock. Covers the S3 sum/window/ties, S5 frozen
 * history, the ceremony projection, and the drift guard that proves the live
 * read and `closeSeason`'s snapshot describe the same rows.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { addDaysToLocalDate, startOfLocalDay } from "@/lib/schedule";
import { closeSeason } from "./close";
import {
  getCeremony,
  getLiveStandings,
  getSeasonHistory,
  type StandingRow,
} from "./standings";

const TZ = "America/Los_Angeles";
const SEASON_START = "2026-03-02";
const SEASON_END = addDaysToLocalDate(SEASON_START, 2 * 7 - 1);
const DAY_AFTER = addDaysToLocalDate(SEASON_END, 1);

function dayStartIso(localDate: string): string {
  return startOfLocalDay(localDate, TZ).toISOString();
}

async function seedHousehold(id = "hh-standings", timezone = TZ): Promise<string> {
  await getDb()!
    .prepare(`INSERT INTO households (id, name, slug, timezone) VALUES (?, ?, ?, ?)`)
    .run(id, id, id, timezone);
  return id;
}

async function seedUser(userId: string, name: string): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO users (id, email, name) VALUES (?, ?, ?)`)
    .run(userId, `${userId}@standings.test`, name);
}

async function seedMember(
  householdId: string,
  userId: string,
  name: string,
  role: "parent" | "child" | "helper" = "child",
): Promise<void> {
  await seedUser(userId, name);
  await getDb()!
    .prepare(
      `INSERT INTO memberships (id, household_id, user_id, role, points_total)
       VALUES (?, ?, ?, ?, 0)`,
    )
    .run(`mem-${userId}`, householdId, userId, role);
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

async function frozenParticipation(periodId: string): Promise<StandingRow[]> {
  const rows = (await getDb()!
    .prepare(
      `SELECT r.user_id, u.name, u.avatar_url, m.role,
              r.net_points, r.tasks_completed, r.rank
         FROM award_results r
         JOIN users u ON u.id = r.user_id
         LEFT JOIN memberships m
           ON m.household_id = r.household_id AND m.user_id = r.user_id
        WHERE r.period_id = ? AND r.award = 'participation'
        ORDER BY r.user_id`,
    )
    .all(periodId)) as any[];

  // Deliberately not re-sorted: the drift guard must inspect the frozen rows
  // as `closeSeason` wrote them, not replay the comparison it is checking.
  return rows.map((row) => ({
    userId: row.user_id,
    name: row.name,
    avatarUrl: row.avatar_url ?? null,
    role: row.role ?? "child",
    netPoints: Number(row.net_points),
    tasksCompleted: Number(row.tasks_completed),
    rank: row.rank === null ? null : Number(row.rank),
  }));
}

/** Podium rows in the order `closeSeason` ranked them. */
async function frozenPodium(
  periodId: string,
): Promise<Array<{ userId: string; rank: number | null }>> {
  const rows = (await getDb()!
    .prepare(
      `SELECT user_id, rank
         FROM award_results
        WHERE period_id = ?
          AND award IN ('champion', 'runner_up', 'third_place')
        ORDER BY rank`,
    )
    .all(periodId)) as any[];

  return rows.map((row) => ({
    userId: row.user_id,
    rank: row.rank === null ? null : Number(row.rank),
  }));
}

beforeEach(async () => {
  await resetDb();
});

describe("getLiveStandings (S3/S4)", () => {
  it("sums every ledger row into net but counts only work rows as tasks", async () => {
    const householdId = await seedHousehold();
    await seedMember(householdId, "u-alice", "Alice", "parent");
    await seedMember(householdId, "u-bob", "Bob", "child");
    await seedPeriod(householdId);

    await seedLedger(householdId, "u-alice", "work", 10);
    await seedLedger(householdId, "u-alice", "work", 5);
    await seedLedger(householdId, "u-alice", "loss_penalty", -4);
    await seedLedger(householdId, "u-bob", "work", 3);

    const live = await getLiveStandings(householdId, TZ);
    expect(live).not.toBeNull();
    expect(live!.standings.map((row) => row.userId)).toEqual(["u-alice", "u-bob"]);
    expect(live!.standings[0]).toMatchObject({
      name: "Alice",
      netPoints: 11,
      tasksCompleted: 2,
      rank: 1,
    });
    expect(live!.standings[1]).toMatchObject({ netPoints: 3, tasksCompleted: 1, rank: 2 });
  });

  it("includes a member with no ledger rows at zero net and zero tasks", async () => {
    const householdId = await seedHousehold();
    await seedMember(householdId, "u-active", "Active");
    await seedMember(householdId, "u-quiet", "Quiet");
    await seedPeriod(householdId);

    await seedLedger(householdId, "u-active", "work", 4);

    const live = await getLiveStandings(householdId, TZ);
    expect(live!.standings.map((row) => row.userId)).toEqual(["u-active", "u-quiet"]);
    expect(live!.standings[1]).toMatchObject({
      name: "Quiet",
      netPoints: 0,
      tasksCompleted: 0,
      rank: 2,
    });
  });

  it("includes the first day, excludes the day after the inclusive end", async () => {
    const householdId = await seedHousehold();
    await seedMember(householdId, "u-window", "Window");

    await seedLedger(householdId, "u-window", "work", 10, dayStartIso(SEASON_START));
    await seedLedger(householdId, "u-window", "work", 7, dayStartIso(SEASON_END));
    await seedLedger(householdId, "u-window", "work", 100, dayStartIso(addDaysToLocalDate(SEASON_START, -1)));
    await seedLedger(householdId, "u-window", "work", 50, dayStartIso(DAY_AFTER));
    await seedPeriod(householdId);

    const live = await getLiveStandings(householdId, TZ);
    expect(live!.standings[0]).toMatchObject({ netPoints: 17, tasksCompleted: 2 });
  });

  it("orders by net, then tasks, then display name (S3)", async () => {
    const householdId = await seedHousehold();
    await seedMember(householdId, "u-cat", "Cat");
    await seedMember(householdId, "u-bob", "Bob");
    await seedMember(householdId, "u-amy", "Amy");
    await seedMember(householdId, "u-zoe", "Zoe");
    await seedPeriod(householdId);

    await seedLedger(householdId, "u-cat", "work", 12);
    await seedLedger(householdId, "u-bob", "work", 4);
    await seedLedger(householdId, "u-bob", "work", 3);
    await seedLedger(householdId, "u-bob", "work", 3);
    await seedLedger(householdId, "u-amy", "work", 10);
    await seedLedger(householdId, "u-zoe", "work", 10);

    const live = await getLiveStandings(householdId, TZ);
    expect(live!.standings.map((row) => row.userId)).toEqual([
      "u-cat",
      "u-bob",
      "u-amy",
      "u-zoe",
    ]);
    expect(live!.standings.map((row) => row.rank)).toEqual([1, 2, 3, 4]);
  });

  it("returns null when there is no open period", async () => {
    const householdId = await seedHousehold();
    await seedMember(householdId, "u-closed", "Closed");
    await seedPeriod(householdId, { closedAt: "2026-03-16T00:00:00.000Z" });

    expect(await getLiveStandings(householdId, TZ)).toBeNull();
  });

  it("returns null when the household has no period rows at all", async () => {
    const householdId = await seedHousehold();
    await seedMember(householdId, "u-no-period", "No Period");

    expect(await getLiveStandings(householdId, TZ)).toBeNull();
  });
});

describe("getSeasonHistory (S5)", () => {
  it("lists closed seasons newest first and joins the champion, null when none", async () => {
    const householdId = await seedHousehold();
    await seedUser("u-champ", "Champion");
    const oldId = await seedPeriod(householdId, {
      seasonIndex: 1,
      startsOn: "2026-02-16",
      endsOn: "2026-03-01",
      closedAt: "2026-03-02T00:00:00.000Z",
    });
    const newId = await seedPeriod(householdId, {
      seasonIndex: 2,
      startsOn: SEASON_START,
      endsOn: SEASON_END,
      closedAt: "2026-03-16T00:00:00.000Z",
    });
    await seedResult(householdId, newId, "u-champ", "champion", 40, 5, 1);

    const history = await getSeasonHistory(householdId);
    expect(history.map((season) => season.id)).toEqual([newId, oldId]);
    expect(history[0]).toMatchObject({
      seasonIndex: 2,
      championName: "Champion",
      closedAt: "2026-03-16T00:00:00.000Z",
    });
    expect(history[1]).toMatchObject({ seasonIndex: 1, championName: null, closedAt: "2026-03-02T00:00:00.000Z" });
  });
});

describe("getCeremony (S5/S7/S10)", () => {
  async function seedCeremony() {
    const householdId = await seedHousehold();
    const periodId = await seedPeriod(householdId, { closedAt: "2026-03-16T00:00:00.000Z" });
    await seedMember(householdId, "u-mia", "Mia", "parent");
    await seedMember(householdId, "u-leo", "Leo", "child");
    await seedMember(householdId, "u-ada", "Ada", "parent");
    await seedMember(householdId, "u-sam", "Sam", "parent");
    await seedMember(householdId, "u-zed", "Zed", "child");

    await seedResult(householdId, periodId, "u-mia", "champion", 40, 5, 1);
    await seedResult(householdId, periodId, "u-leo", "runner_up", 30, 4, 2);
    await seedResult(householdId, periodId, "u-ada", "third_place", 20, 3, 3);
    await seedResult(householdId, periodId, "u-sam", "unicorn", 25, 2, null);
    for (const [userId, net, tasks] of [
      ["u-mia", 40, 5],
      ["u-leo", 30, 4],
      ["u-ada", 20, 3],
      ["u-sam", 25, 2],
      ["u-zed", 5, 0],
    ] as const) {
      await seedResult(householdId, periodId, userId, "participation", net, tasks, null);
    }
    return { householdId, periodId };
  }

  it("returns podium by rank, the unicorn, and every member ordered", async () => {
    const { householdId, periodId } = await seedCeremony();

    const ceremony = await getCeremony(householdId, periodId);
    expect(ceremony).not.toBeNull();
    expect(ceremony!.season.championName).toBe("Mia");
    expect(ceremony!.podium.map((row) => row.userId)).toEqual(["u-mia", "u-leo", "u-ada"]);
    expect(ceremony!.unicorn?.userId).toBe("u-sam");
    expect(ceremony!.participation.map((row) => row.userId)).toEqual([
      "u-mia",
      "u-leo",
      "u-sam",
      "u-ada",
      "u-zed",
    ]);
  });

  it("returns unicorn: null but keeps podium and participation when no unicorn was frozen", async () => {
    const householdId = await seedHousehold();
    const periodId = await seedPeriod(householdId, { closedAt: "2026-03-16T00:00:00.000Z" });
    await seedMember(householdId, "u-no-uni-a", "Ana", "parent");
    await seedMember(householdId, "u-no-uni-b", "Ben", "child");

    await seedResult(householdId, periodId, "u-no-uni-a", "champion", 20, 2, 1);
    await seedResult(householdId, periodId, "u-no-uni-b", "runner_up", 10, 1, 2);
    await seedResult(householdId, periodId, "u-no-uni-a", "participation", 20, 2, null);
    await seedResult(householdId, periodId, "u-no-uni-b", "participation", 10, 1, null);

    const ceremony = await getCeremony(householdId, periodId);
    expect(ceremony).not.toBeNull();
    expect(ceremony!.unicorn).toBeNull();
    expect(ceremony!.podium.map((row) => row.userId)).toEqual(["u-no-uni-a", "u-no-uni-b"]);
    expect(ceremony!.participation.map((row) => row.userId)).toEqual([
      "u-no-uni-a",
      "u-no-uni-b",
    ]);
  });

  it("is null for an open, unknown or another household's period", async () => {
    const { householdId } = await seedCeremony();
    const openId = await seedPeriod(householdId, { id: "ap-open", seasonIndex: 9 });
    expect(await getCeremony(householdId, openId)).toBeNull();
    expect(await getCeremony(householdId, "ap-missing")).toBeNull();

    const otherHousehold = await seedHousehold("hh-other");
    const otherId = await seedPeriod(otherHousehold, {
      id: "ap-other",
      closedAt: "2026-03-16T00:00:00.000Z",
    });
    expect(await getCeremony(householdId, otherId)).toBeNull();
  });
});

describe("drift guard: live read and frozen snapshot agree", () => {
  it("closeSeason freezes the same order, net and task counts as getLiveStandings", async () => {
    const householdId = await seedHousehold();
    await seedMember(householdId, "u-live-a", "Alice", "parent");
    await seedMember(householdId, "u-live-b", "Bob", "child");
    await seedMember(householdId, "u-live-c", "Cara", "parent");
    const periodId = await seedPeriod(householdId);

    await seedLedger(householdId, "u-live-a", "work", 10);
    await seedLedger(householdId, "u-live-a", "work", 5);
    await seedLedger(householdId, "u-live-a", "verification", -2);
    await seedLedger(householdId, "u-live-b", "work", 10);
    await seedLedger(householdId, "u-live-b", "work", 10);
    await seedLedger(householdId, "u-live-c", "work", 15);
    await seedLedger(householdId, "u-live-c", "loss_penalty", -5);

    const live = await getLiveStandings(householdId, TZ);
    const closed = await closeSeason(periodId, TZ);
    expect(closed).not.toBeNull();
    expect(closed!.championName).toBe(live!.standings[0].name);

    // Net/task drift: compare the frozen rows to the live rows by identity.
    const frozen = await frozenParticipation(periodId);
    const frozenByUser = new Map(frozen.map((row) => [row.userId, row]));
    expect(frozenByUser.size).toBe(live!.standings.length);
    for (const row of live!.standings) {
      expect(frozenByUser.get(row.userId)).toMatchObject({
        netPoints: row.netPoints,
        tasksCompleted: row.tasksCompleted,
      });
    }

    // Ordering drift: the frozen podium's own `rank` order must match the live
    // top three. This inspects the authoritative rows, not a replay of the
    // comparison under test.
    const podium = await frozenPodium(periodId);
    expect(podium.map((row) => row.userId)).toEqual(
      live!.standings.slice(0, 3).map((row) => row.userId),
    );
    expect(podium.map((row) => row.rank)).toEqual([1, 2, 3]);
  });
});
