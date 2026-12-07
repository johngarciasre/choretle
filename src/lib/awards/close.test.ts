/**
 * P1: season close, ranking, awards and coupon issuance.
 *
 * Every day key and instant is pinned explicitly (`2026-03-…` in the household's
 * zone), so nothing here depends on the machine clock. The tick is only used
 * where its retry protocol is the thing under test, and it is handed a `now`
 * derived from the same day key.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { addDaysToLocalDate, startOfLocalDay, todayIn } from "@/lib/schedule";
import { closeSeason, ensureOpenSeason, ensureSeasonRoll } from "./close";
import { publishSeasonAwards } from "./notify";
import { runHouseholdDay } from "@/lib/tick";
import { TestHarness } from "@/__tests__/integration/harness";
import { clearGeneratedLists, signInAndGetHousehold } from "@/__tests__/integration/fixtures";

const TZ = "America/Los_Angeles";

// A two-week season: Monday 2026-03-02 through Sunday 2026-03-15 inclusive.
const SEASON_START = "2026-03-02";
const SEASON_END = addDaysToLocalDate(SEASON_START, 2 * 7 - 1);
const DAY_AFTER = addDaysToLocalDate(SEASON_END, 1);

function dayStartIso(localDate: string): string {
  return startOfLocalDay(localDate, TZ).toISOString();
}

function noonOn(localDate: string, timezone = TZ): Date {
  return new Date(startOfLocalDay(localDate, timezone).getTime() + 12 * 60 * 60 * 1000);
}

async function seedHousehold(id = "hh-close", timezone = TZ): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO households (id, name, slug, timezone) VALUES (?, ?, ?, ?)`)
    .run(id, id, id, timezone);
}

async function seedSettings(
  householdId = "hh-close",
  overrides: {
    awardsEnabled?: boolean;
    unicornEnabled?: boolean;
    couponsEnabled?: boolean;
    seasonLengthWeeks?: number;
    feesEnabled?: boolean;
  } = {},
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO household_points_settings
         (household_id, awards_enabled, unicorn_enabled, coupons_enabled,
          season_length_weeks, fees_enabled)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      householdId,
      overrides.awardsEnabled ?? true,
      overrides.unicornEnabled ?? true,
      overrides.couponsEnabled ?? true,
      overrides.seasonLengthWeeks ?? 2,
      overrides.feesEnabled ?? true,
    );
}

interface MemberSpec {
  userId: string;
  name: string;
  role: "parent" | "child" | "helper";
  rows: Array<[kind: string, points: number]>;
}

async function seedMembers(
  householdId: string,
  members: MemberSpec[],
  ledgerDate = "2026-03-05",
): Promise<void> {
  for (const member of members) {
    await getDb()!
      .prepare(`INSERT INTO users (id, email, name) VALUES (?, ?, ?)`)
      .run(member.userId, `${member.userId}@close.test`, member.name);
    await getDb()!
      .prepare(
        `INSERT INTO memberships (id, household_id, user_id, role, points_total)
         VALUES (?, ?, ?, ?, 0)`,
      )
      .run(`mem-${member.userId}`, householdId, member.userId, member.role);

    for (const [kind, points] of member.rows) {
      await seedLedger(householdId, member.userId, kind, points, dayStartIso(ledgerDate));
    }
  }
}

async function seedLedger(
  householdId: string,
  userId: string,
  kind: string,
  points: number,
  createdAt: string,
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO points_ledger (id, household_id, user_id, kind, points, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(`pl-${crypto.randomUUID()}`, householdId, userId, kind, points, createdAt);
}

async function seedAssignmentEvent(
  householdId: string,
  assignedBy: string,
  {
    assignedTo = assignedBy,
    jobId = `job-${crypto.randomUUID()}`,
    createdAt = dayStartIso("2026-03-05"),
  }: { assignedTo?: string; jobId?: string; createdAt?: string } = {},
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO assignment_events (id, household_id, job_id, assigned_to, assigned_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(`ae-${crypto.randomUUID()}`, householdId, jobId, assignedTo, assignedBy, createdAt);
}

async function seedAssignmentEvents(householdId: string, assignedBy: string, n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await seedAssignmentEvent(householdId, assignedBy);
  }
}

async function seedList(
  householdId: string,
  id = `list-${crypto.randomUUID()}`,
): Promise<string> {
  await getDb()!
    .prepare(
      `INSERT INTO lists (id, slate_id, household_id, name, start_date, period, status)
       VALUES (?, ?, ?, 'Close-test list', '2026-03-02T00:00:00.000Z', 'day', 'active')`,
    )
    .run(id, `slate-${crypto.randomUUID()}`, householdId);
  return id;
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

async function periodsOf(householdId = "hh-close"): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT * FROM award_periods WHERE household_id = ? ORDER BY season_index`)
    .all(householdId)) as any[];
}

async function resultsOf(periodId: string): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT * FROM award_results WHERE period_id = ? ORDER BY award, rank, user_id`)
    .all(periodId)) as any[];
}

async function couponsOf(householdId = "hh-close"): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT * FROM coupons WHERE household_id = ? ORDER BY kind, user_id`)
    .all(householdId)) as any[];
}

async function eventsOf(householdId = "hh-close"): Promise<any[]> {
  return (await getDb()!
    .prepare(
      `SELECT * FROM notification_events WHERE household_id = ? ORDER BY created_at, type`,
    )
    .all(householdId)) as any[];
}

async function inboxOf(householdId = "hh-close"): Promise<any[]> {
  return (await getDb()!
    .prepare(
      `SELECT n.*, e.type, e.dedupe_key, e.payload
         FROM notifications n
         JOIN notification_events e ON e.id = n.event_id
        WHERE n.household_id = ?
        ORDER BY n.recipient_user_id, e.type`,
    )
    .all(householdId)) as any[];
}

async function eventOfType(
  type: string,
  householdId = "hh-close",
): Promise<any | undefined> {
  return (await eventsOf(householdId)).find((event) => event.type === type);
}

function payloadOf(event: any): any {
  return typeof event.payload === "string" ? JSON.parse(event.payload) : event.payload;
}

describe("season machinery: close.ts", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("opens season 1 lazily on the first call and never duplicates it", async () => {
    await seedHousehold();
    await seedSettings();

    const first = await ensureOpenSeason("hh-close", TZ, SEASON_START);
    expect(first).toMatchObject({
      seasonIndex: 1,
      startsOn: SEASON_START,
      endsOn: SEASON_END,
    });

    const second = await ensureOpenSeason("hh-close", TZ, SEASON_START);
    expect(second?.id).toBe(first?.id);
    expect(await periodsOf()).toHaveLength(1);
  });

  it("rolls a passed boundary: closes the old season and chains the next (S2)", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["work", 10]] },
    ]);
    const oldPeriod = await seedPeriod("hh-close");

    const roll = await ensureSeasonRoll("hh-close", TZ, DAY_AFTER);
    expect(roll.closed?.periodId).toBe(oldPeriod);

    const periods = await periodsOf();
    expect(periods).toHaveLength(2);
    expect(periods[0].id).toBe(oldPeriod);
    expect(periods[0].closed_at).not.toBeNull();
    expect(periods[1]).toMatchObject({
      season_index: 2,
      starts_on: DAY_AFTER,
      ends_on: addDaysToLocalDate(DAY_AFTER, 2 * 7 - 1),
      closed_at: null,
    });
    // `starts_on` is exactly the day after the previous season's inclusive end.
    expect(periods[1].starts_on).toBe(addDaysToLocalDate(periods[0].ends_on, 1));
  });

  it("closeSeason is idempotent: the second call returns null and changes nothing", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["work", 10]] },
    ]);
    const periodId = await seedPeriod("hh-close");

    const first = await closeSeason(periodId, TZ);
    expect(first).not.toBeNull();
    const resultsBefore = await resultsOf(periodId);
    const couponsBefore = await couponsOf();
    expect(resultsBefore.length).toBeGreaterThan(0);

    const second = await closeSeason(periodId, TZ);
    expect(second).toBeNull();
    expect(await resultsOf(periodId)).toEqual(resultsBefore);
    expect(await couponsOf()).toEqual(couponsBefore);
  });

  it("recovers the closed-history-no-open state by chaining the next season", async () => {
    await seedHousehold();
    await seedSettings();
    const closed = await seedPeriod("hh-close", {
      startsOn: "2026-01-05",
      endsOn: "2026-01-18",
      closedAt: dayStartIso("2026-01-19"),
    });

    const opened = await ensureOpenSeason("hh-close", TZ, "2026-01-20");
    expect(opened).toMatchObject({
      seasonIndex: 2,
      startsOn: "2026-01-19",
      endsOn: addDaysToLocalDate("2026-01-19", 2 * 7 - 1),
    });
    // Never a second season 1, which would collide with the unique key.
    expect(await periodsOf()).toHaveLength(2);
    expect((await periodsOf())[0].id).toBe(closed);

    // The chained season starts in the past, so the very next roll closes it and
    // opens season 3 — recovery is not a dead end.
    const roll = await ensureSeasonRoll("hh-close", TZ, "2026-02-10");
    expect(roll.closed).not.toBeNull();
    const periods = await periodsOf();
    expect(periods.map((period) => period.season_index)).toEqual([1, 2, 3]);
    expect(periods[1].closed_at).not.toBeNull();
  });

  it("retrying the boundary day twice closes once and opens one next season", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["work", 10]] },
    ]);
    const oldPeriod = await seedPeriod("hh-close");
    const now = noonOn(DAY_AFTER);

    const first = await runHouseholdDay("hh-close", DAY_AFTER, now);
    const resultsAfterFirst = await resultsOf(oldPeriod);
    expect(resultsAfterFirst.length).toBeGreaterThan(0);

    const second = await runHouseholdDay("hh-close", DAY_AFTER, now);
    expect(second.errors).toEqual([]);

    const periods = await periodsOf();
    expect(periods).toHaveLength(2);
    expect(periods.filter((period) => period.closed_at === null)).toHaveLength(1);
    expect(await resultsOf(oldPeriod)).toEqual(resultsAfterFirst);
    expect(first.localDate).toBe(DAY_AFTER);
  });

  it("keeps a closed snapshot frozen when the open season is corrected (S5)", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["work", 10]] },
    ]);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);
    const frozen = await resultsOf(periodId);

    // A correction today belongs to the next (open) season, not the closed one.
    await seedLedger("hh-close", "u-ann", "work_reversal", -10, dayStartIso("2026-03-20"));

    expect(await resultsOf(periodId)).toEqual(frozen);
    expect(frozen.find((row) => row.user_id === "u-ann" && row.award === "champion")).toMatchObject({
      net_points: 10,
      tasks_completed: 1,
    });
  });

  const tieCases: Array<{
    label: string;
    first: MemberSpec[];
    second: MemberSpec[];
    expected: [string, string];
  }> = [
    {
      label: "net points descending",
      first: [{ userId: "u-high", name: "High", role: "child", rows: [["work", 10]] }],
      second: [{ userId: "u-low", name: "Low", role: "child", rows: [["work", 5]] }],
      expected: ["u-high", "u-low"],
    },
    {
      label: "task count descending on a net tie",
      first: [
        { userId: "u-one", name: "One", role: "child", rows: [["work", 5], ["adjustment", 5]] },
      ],
      second: [{ userId: "u-two", name: "Two", role: "child", rows: [["work", 5], ["work", 5]] }],
      expected: ["u-two", "u-one"],
    },
    {
      label: "display name ascending on a net and task tie",
      first: [{ userId: "u-zelda", name: "Zelda", role: "child", rows: [["work", 5]] }],
      second: [{ userId: "u-alice", name: "Alice", role: "child", rows: [["work", 5]] }],
      expected: ["u-alice", "u-zelda"],
    },
  ];

  it.each(tieCases)("breaks ties by $label (S3)", async (case_) => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [...case_.first, ...case_.second]);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    const podium = (await resultsOf(periodId))
      .filter((row) => ["champion", "runner_up", "third_place"].includes(row.award))
      .sort((a, b) => a.rank - b.rank)
      .map((row) => row.user_id);
    expect(podium).toEqual(case_.expected);
  });

  it("awards no Unicorn when the household has no parent", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-kid", name: "Kid", role: "child", rows: [["work", 10]] },
    ]);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    expect(await resultsOf(periodId)).not.toContainEqual(
      expect.objectContaining({ award: "unicorn" }),
    );
  });

  it("awards the Unicorn to a lone parent even with zero management points", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-parent", name: "Parent", role: "parent", rows: [["work", 2]] },
      { userId: "u-kid", name: "Kid", role: "child", rows: [["work", 1]] },
    ]);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    const unicorn = (await resultsOf(periodId)).find((row) => row.award === "unicorn");
    expect(unicorn).toMatchObject({ user_id: "u-parent", net_points: 2, tasks_completed: 1 });
  });

  it("picks the parent with the most management points (assignment + verification)", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      {
        userId: "u-assign",
        name: "Assigner",
        role: "parent",
        rows: [["assignment", 5], ["verification", 5]],
      },
      { userId: "u-verify", name: "Verifier", role: "parent", rows: [["verification", 5]] },
      { userId: "u-kid", name: "Kid", role: "child", rows: [["work", 50]] },
    ]);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    const unicorn = (await resultsOf(periodId)).find((row) => row.award === "unicorn");
    expect(unicorn?.user_id).toBe("u-assign");
    // A child with a huge net is never the Unicorn.
    expect(unicorn?.user_id).not.toBe("u-kid");
  });

  it("breaks a Unicorn management tie by the S3 standing (names reversed so alphabetical would fail)", async () => {
    await seedHousehold();
    await seedSettings();
    // Equal management points, so S3 ranks by net. The higher-net parent is
    // named "Zed" and the lower-net parent "Ann" on purpose: an alphabetical
    // fallback would pick "Ann" and fail this assertion.
    await seedMembers("hh-close", [
      { userId: "u-early", name: "Ann", role: "parent", rows: [["assignment", 5], ["work", 1]] },
      { userId: "u-late", name: "Zed", role: "parent", rows: [["assignment", 5], ["work", 10]] },
    ]);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    const unicorn = (await resultsOf(periodId)).find((row) => row.award === "unicorn");
    expect(unicorn?.user_id).toBe("u-late");
  });

  it("writes participation for all and lets one member hold several awards", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["work", 20], ["assignment", 10]] },
      { userId: "u-bob", name: "Bob", role: "child", rows: [["work", 10]] },
      { userId: "u-cy", name: "Cy", role: "child", rows: [["work", 5]] },
      { userId: "u-dee", name: "Dee", role: "child", rows: [["work", 1]] },
    ]);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    const rows = await resultsOf(periodId);
    const awardsFor = (userId: string) =>
      rows.filter((row) => row.user_id === userId).map((row) => row.award).sort();

    expect(awardsFor("u-ann")).toEqual(["champion", "participation", "unicorn"]);
    expect(awardsFor("u-bob")).toEqual(["participation", "runner_up"]);
    expect(awardsFor("u-dee")).toEqual(["participation"]);
    expect(rows.filter((row) => row.award === "participation")).toHaveLength(4);
  });

  for (const assignments of [0, 4, 5, 10, 12]) {
    it(`issues floor(${assignments}/5) leader appreciation coupons`, async () => {
      await seedHousehold();
      await seedSettings();
      await seedMembers("hh-close", [
        { userId: "u-parent", name: "Parent", role: "parent", rows: [] },
      ]);
      await seedAssignmentEvents("hh-close", "u-parent", assignments);
      const periodId = await seedPeriod("hh-close");

      await closeSeason(periodId, TZ);

      const leader = (await couponsOf()).filter((row) => row.kind === "leader_appreciation");
      expect(leader).toHaveLength(Math.floor(assignments / 5));
      for (const coupon of leader) {
        expect(coupon).toMatchObject({
          user_id: "u-parent",
          period_id: periodId,
          label: "30-minute Leader Appreciation",
          used_at: null,
          used_by: null,
        });
      }
    });
  }

  it("counts a self-assignment completion and ignores non-parent assigners", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-parent", name: "Parent", role: "parent", rows: [] },
      { userId: "u-kid", name: "Kid", role: "child", rows: [] },
    ]);
    const periodId = await seedPeriod("hh-close");

    // A self-assignment records the same user as assigner and assignee, so these
    // five events are the parent's own assigning work.
    await seedAssignmentEvents("hh-close", "u-parent", 5);
    // A child's ten assignment actions never earn the parent coupon.
    await seedAssignmentEvents("hh-close", "u-kid", 10);

    await closeSeason(periodId, TZ);

    const leader = (await couponsOf()).filter((row) => row.kind === "leader_appreciation");
    expect(leader).toHaveLength(1);
    expect(leader[0].user_id).toBe("u-parent");
  });

  it("does not depend on the assignment fee: fees off still issues the coupons", async () => {
    await seedHousehold();
    await seedSettings("hh-close", { feesEnabled: false });
    await seedMembers("hh-close", [
      { userId: "u-parent", name: "Parent", role: "parent", rows: [] },
    ]);
    await seedAssignmentEvents("hh-close", "u-parent", 12);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    const leader = (await couponsOf()).filter((row) => row.kind === "leader_appreciation");
    expect(leader).toHaveLength(2);
    expect(leader.every((row) => row.user_id === "u-parent")).toBe(true);
  });

  it("does not count status-only uncompletion/recompletion as new assignments", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-parent", name: "Parent", role: "parent", rows: [] },
    ]);
    await seedAssignmentEvents("hh-close", "u-parent", 5);
    // A real job, assigned once, then driven through status-only writes. The
    // trigger records the create (outside the pinned window) but no status
    // write, so the window tally stays five.
    const listId = await seedList("hh-close");
    await getDb()!
      .prepare(
        `INSERT INTO jobs (id, list_id, assigned_to, assigned_by, name, points, status)
         VALUES ('job-status', ?, 'u-kid', 'u-parent', 'Status job', 2, 'todo')`,
      )
      .run(listId);
    for (const status of ["done", "todo", "done"]) {
      await getDb()!
        .prepare(`UPDATE jobs SET status = ?, completed_at = CASE WHEN ? = 'done' THEN now() ELSE NULL END WHERE id = 'job-status'`)
        .run(status, status);
    }
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    expect((await couponsOf()).filter((row) => row.kind === "leader_appreciation")).toHaveLength(1);
  });

  it("counts every reassignment action, not just the first assignment", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-parent", name: "Parent", role: "parent", rows: [] },
    ]);
    // Three initial assignments plus two reassignments of those same jobs.
    const jobA = "job-reassign-a";
    const jobB = "job-reassign-b";
    await seedAssignmentEvent("hh-close", "u-parent", { assignedTo: "u-kid", jobId: jobA });
    await seedAssignmentEvent("hh-close", "u-parent", { assignedTo: "u-kid", jobId: jobB });
    await seedAssignmentEvent("hh-close", "u-parent", { assignedTo: "u-other", jobId: jobA });
    await seedAssignmentEvent("hh-close", "u-parent", { assignedTo: "u-other", jobId: jobB });
    await seedAssignmentEvent("hh-close", "u-parent", { assignedTo: "u-kid", jobId: jobA });
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    expect((await couponsOf()).filter((row) => row.kind === "leader_appreciation")).toHaveLength(1);
  });

  it("issues a Unicorn coupon only when both Unicorn and coupons are enabled", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-parent", name: "Parent", role: "parent", rows: [["assignment", 5]] },
    ]);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    const unicornCoupons = (await couponsOf()).filter((row) => row.kind === "unicorn_time");
    expect(unicornCoupons).toHaveLength(1);
    expect(unicornCoupons[0]).toMatchObject({
      user_id: "u-parent",
      period_id: periodId,
      label: "30-minute Unicorn Time",
      used_at: null,
      used_by: null,
    });
  });

  it("issues no coupons at all when coupons are disabled", async () => {
    await seedHousehold();
    await seedSettings("hh-close", { couponsEnabled: false });
    await seedMembers("hh-close", [
      {
        userId: "u-parent",
        name: "Parent",
        role: "parent",
        rows: Array.from({ length: 10 }, () => ["assignment", 2] as [string, number]),
      },
    ]);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    expect(await couponsOf()).toEqual([]);
    // The award itself is not a coupon and still happens.
    expect((await resultsOf(periodId)).some((row) => row.award === "unicorn")).toBe(true);
  });

  it("removes the Unicorn award and coupon when Unicorn is disabled", async () => {
    await seedHousehold();
    await seedSettings("hh-close", { unicornEnabled: false });
    await seedMembers("hh-close", [
      { userId: "u-parent", name: "Parent", role: "parent", rows: [] },
    ]);
    await seedAssignmentEvents("hh-close", "u-parent", 5);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    expect((await resultsOf(periodId)).some((row) => row.award === "unicorn")).toBe(false);
    expect((await couponsOf()).some((row) => row.kind === "unicorn_time")).toBe(false);
    // Leader appreciation is a separate switch and still fires.
    expect((await couponsOf()).filter((row) => row.kind === "leader_appreciation")).toHaveLength(1);
  });

  it("does nothing at all when awards are disabled", async () => {
    await seedHousehold("hh-off");
    await seedSettings("hh-off", { awardsEnabled: false });
    await seedHousehold("hh-off-stale");
    await seedSettings("hh-off-stale", { awardsEnabled: false });
    await seedMembers("hh-off-stale", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["work", 10]] },
    ]);
    const stale = await seedPeriod("hh-off-stale");

    expect(await ensureOpenSeason("hh-off", TZ, SEASON_START)).toBeNull();
    const roll = await ensureSeasonRoll("hh-off-stale", TZ, DAY_AFTER);

    expect(roll).toEqual({ closed: null, open: null });
    expect(await periodsOf("hh-off")).toHaveLength(0);
    const staleRow = (await periodsOf("hh-off-stale"))[0];
    expect(staleRow.id).toBe(stale);
    expect(staleRow.closed_at).toBeNull();
    expect(await couponsOf("hh-off-stale")).toEqual([]);
    expect(await resultsOf(stale)).toEqual([]);
  });
});

describe("season machinery: notifications published at the roll (S12)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("publishes season_closed once to every member after the close commits", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["work", 10]] },
      { userId: "u-bob", name: "Bob", role: "child", rows: [["work", 5]] },
      { userId: "u-cy", name: "Cy", role: "helper", rows: [["work", 1]] },
    ]);
    const periodId = await seedPeriod("hh-close");

    await ensureSeasonRoll("hh-close", TZ, DAY_AFTER);

    const events = (await eventsOf()).filter((event) => event.type === "season_closed");
    expect(events).toHaveLength(1);
    expect(events[0].dedupe_key).toBe(`season-closed-${periodId}`);
    expect(payloadOf(events[0])).toEqual({
      periodId,
      seasonNumber: 1,
      startsOn: SEASON_START,
      endsOn: SEASON_END,
      championName: "Ann",
    });

    const recipients = (await inboxOf())
      .filter((row) => row.event_id === events[0].id)
      .map((row) => row.recipient_user_id)
      .sort();
    expect(recipients).toEqual(["u-ann", "u-bob", "u-cy"]);
  });

  it("publishes coupon_awarded for every issued coupon to that recipient only", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["assignment", 5]] },
      { userId: "u-bob", name: "Bob", role: "child", rows: [["work", 5]] },
    ]);
    // Five actions earn one leader coupon; the parent is also the Unicorn.
    await seedAssignmentEvents("hh-close", "u-ann", 5);
    const periodId = await seedPeriod("hh-close");

    await ensureSeasonRoll("hh-close", TZ, DAY_AFTER);

    const coupons = await couponsOf();
    expect(coupons.every((coupon) => coupon.period_id === periodId)).toBe(true);
    const events = (await eventsOf()).filter((event) => event.type === "coupon_awarded");
    expect(events).toHaveLength(coupons.length);
    expect(events.map((event) => event.dedupe_key).sort()).toEqual(
      coupons.map((coupon) => `coupon-${coupon.id}`).sort(),
    );

    const inbox = await inboxOf();
    for (const coupon of coupons) {
      const event = events.find((row) => row.dedupe_key === `coupon-${coupon.id}`)!;
      expect(event).toBeDefined();
      expect(payloadOf(event)).toEqual({
        couponId: coupon.id,
        kind: coupon.kind,
        label: coupon.label,
      });

      const recipients = inbox
        .filter((row) => row.event_id === event.id)
        .map((row) => row.recipient_user_id);
      expect(recipients).toEqual([coupon.user_id]);
    }
    // Unicorn + one leader coupon, one event each.
    expect(coupons).toHaveLength(2);
  });

  it("does not duplicate notifications on a retried roll", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["work", 10]] },
    ]);
    await seedPeriod("hh-close");

    await ensureSeasonRoll("hh-close", TZ, DAY_AFTER);
    const eventsAfterFirst = await eventsOf();
    const inboxAfterFirst = await inboxOf();
    expect(eventsAfterFirst.length).toBeGreaterThan(0);

    await ensureSeasonRoll("hh-close", TZ, DAY_AFTER);
    expect(await eventsOf()).toEqual(eventsAfterFirst);
    expect(await inboxOf()).toEqual(inboxAfterFirst);
  });

  it("dedupes when the same close result is published a second time", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["assignment", 5]] },
      { userId: "u-bob", name: "Bob", role: "child", rows: [["work", 5]] },
    ]);
    // The parent is both the Unicorn and a leader coupon earner.
    await seedAssignmentEvents("hh-close", "u-ann", 5);
    const periodId = await seedPeriod("hh-close");

    const roll = await ensureSeasonRoll("hh-close", TZ, DAY_AFTER);
    const closed = roll.closed;
    expect(closed).not.toBeNull();
    expect(closed!.coupons.length).toBeGreaterThan(0);

    const eventsBefore = await eventsOf();
    const inboxBefore = await inboxOf();

    // A real retry cannot re-close the season, so exercise the producer's
    // dedupe keys directly with the same committed result.
    await publishSeasonAwards(closed!);

    expect(await eventsOf()).toEqual(eventsBefore);
    expect(await inboxOf()).toEqual(inboxBefore);

    const seasonEvents = eventsBefore.filter((event) => event.type === "season_closed");
    expect(seasonEvents).toHaveLength(1);
    expect(seasonEvents[0].dedupe_key).toBe(`season-closed-${periodId}`);

    const couponEvents = eventsBefore.filter((event) => event.type === "coupon_awarded");
    expect(couponEvents).toHaveLength(closed!.coupons.length);
    expect(couponEvents.map((event) => event.dedupe_key).sort()).toEqual(
      closed!.coupons.map((coupon) => `coupon-${coupon.id}`).sort(),
    );
  });

  it("publishes only season_closed when no coupon is issued", async () => {
    await seedHousehold();
    await seedSettings("hh-close", { couponsEnabled: false });
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["work", 10]] },
    ]);
    await seedPeriod("hh-close");

    await ensureSeasonRoll("hh-close", TZ, DAY_AFTER);

    expect((await eventsOf()).map((event) => event.type)).toEqual(["season_closed"]);
  });

  it("reports a null champion when the household has no members", async () => {
    await seedHousehold();
    await seedSettings();
    await seedPeriod("hh-close");

    await ensureSeasonRoll("hh-close", TZ, DAY_AFTER);

    const event = await eventOfType("season_closed");
    expect(event).toBeDefined();
    expect(payloadOf(event!)).toMatchObject({ championName: null });
    expect((await inboxOf()).filter((row) => row.event_id === event!.id)).toEqual([]);
  });

  it("direct closeSeason publishes nothing; the producer lives at the roll", async () => {
    await seedHousehold();
    await seedSettings();
    await seedMembers("hh-close", [
      { userId: "u-ann", name: "Ann", role: "parent", rows: [["work", 10]] },
    ]);
    const periodId = await seedPeriod("hh-close");

    await closeSeason(periodId, TZ);

    expect(await eventsOf()).toEqual([]);
    expect(await inboxOf()).toEqual([]);
  });
});

async function dailySlateWithTask(
  harness: TestHarness,
  today: string,
  tz: string,
): Promise<string> {
  const slate = await harness.invokeHandler("/api/slates", "POST", {
    name: "Close-test slate",
    frequency: "daily",
    interval: 1,
  });
  expect(slate.status).toBe(201);
  // `shouldGenerateList` floors eligibility at the slate's *UTC* creation day,
  // so a slate created after 00:00 UTC is not yet due for the fixture's local
  // day (west of UTC the local day is still the previous UTC day). Pin it to
  // local midnight, whose UTC day is <= today in every pinned zone, so the test
  // does not depend on the machine clock.
  await getDb()!
    .prepare(`UPDATE slates SET created_at = ? WHERE id = ?`)
    .run(startOfLocalDay(today, tz).toISOString(), slate.body.id);
  const task = await harness.invokeHandler("/api/tasks", "POST", { name: "Dishes", points: 2 });
  await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: [task.body.id] },
    { slateId: slate.body.id },
  );
  // The slate edit reconciles today's list; this test wants the tick to be the
  // first writer, exactly like the tick suite.
  await clearGeneratedLists(slate.body.id);
  return slate.body.id as string;
}

describe("season machinery: tick integration", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("a failed close never fails the household day; generation still runs", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const tz = "America/New_York"; // the fixture pins NY, see fixtures.ts
    const today = todayIn(tz);
    await dailySlateWithTask(harness, today, tz);

    // An open period whose `starts_on` is malformed: closing it throws after the
    // update, which rolls the whole transaction back and leaves the period open
    // for the next tick. The day itself must still generate.
    await getDb()!
      .prepare(
        `INSERT INTO award_periods (id, household_id, season_index, starts_on, ends_on)
         VALUES ('ap-malformed', ?, 1, 'not-a-day', ?)`,
      )
      .run(householdId, addDaysToLocalDate(today, -1));

    const result = await runHouseholdDay(householdId, today, noonOn(today, tz));

    expect(result.errors).toEqual([]);
    expect(result.jobsCreated).toBeGreaterThan(0);
    const period = (await getDb()!
      .prepare(`SELECT closed_at FROM award_periods WHERE id = 'ap-malformed'`)
      .get()) as any;
    expect(period.closed_at).toBeNull();
  });
});
