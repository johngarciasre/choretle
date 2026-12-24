/**
 * P1a of the points economy: migration 006.
 *
 * Schema + backfill assertions. The migration has already auto-run once at DB
 * init, so "first application" is simulated by seeding the pre-migration shape
 * (jobs without a snapshot, memberships with a bare balance, reviews with the
 * old label in `decision_source`) and running the file again. Re-running is the
 * contract: the schema test execs it twice.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";

const MIGRATION = path.join(process.cwd(), "db", "migrations", "006_points_economy.sql");
const MIGRATION_007 = path.join(
  process.cwd(),
  "db",
  "migrations",
  "007_points_ledger_non_scoped_index.sql",
);

function migrationSql(): string {
  return fs.readFileSync(MIGRATION, "utf8");
}

function migration007Sql(): string {
  return fs.readFileSync(MIGRATION_007, "utf8");
}

async function columns(table: string): Promise<string[]> {
  const rows = (await getDb()!
    .prepare(`SELECT column_name FROM information_schema.columns WHERE table_name = ?`)
    .all(table)) as any[];
  return rows.map((row) => row.column_name);
}

async function columnInfo(table: string, column: string): Promise<any> {
  return await getDb()!
    .prepare(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_name = ? AND column_name = ?`,
    )
    .get(table, column);
}

async function indexDef(name: string): Promise<string> {
  const row = (await getDb()!
    .prepare(`SELECT indexdef FROM pg_indexes WHERE indexname = ?`)
    .get(name)) as any;
  return row?.indexdef ?? "";
}

async function checkClause(name: string): Promise<string> {
  const row = (await getDb()!
    .prepare(`SELECT check_clause FROM information_schema.check_constraints WHERE constraint_name = ?`)
    .get(name)) as any;
  return row?.check_clause ?? "";
}

async function seedHousehold(id: string, name = id): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO households (id, name, slug) VALUES (?, ?, ?)`)
    .run(id, name, id);
}

async function seedUser(id: string): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO users (id, email, name) VALUES (?, ?, ?)`)
    .run(id, `${id}@points.test`, id);
}

async function seedMembership(
  id: string,
  householdId: string,
  userId: string,
  role: string,
  pointsTotal: number,
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO memberships (id, household_id, user_id, role, points_total)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(id, householdId, userId, role, pointsTotal);
}

async function seedList(id: string, householdId: string): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO lists (id, slate_id, household_id, name, start_date, period, status)
       VALUES (?, ?, ?, 'L', now(), 'day', 'active')`,
    )
    .run(id, `slate-${id}`, householdId);
}

async function seedDoneJob(
  id: string,
  listId: string,
  assignedTo: string,
  points: number,
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO jobs (id, list_id, assigned_to, name, points, status, completed_at)
       VALUES (?, ?, ?, 'Done chore', ?, 'done', '2026-01-02T03:04:05.000Z')`,
    )
    .run(id, listId, assignedTo, points);
}

let reviewSeq = 0;
async function seedReview(overrides: Record<string, any>): Promise<string> {
  reviewSeq += 1;
  const id = `rev-points-${reviewSeq}-${crypto.randomUUID()}`;
  const row: Record<string, any> = {
    id,
    job_id: `job-rev-${reviewSeq}`,
    household_id: "hh-points",
    ...overrides,
  };
  const keys = Object.keys(row);
  await getDb()!
    .prepare(`INSERT INTO reviews (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
    .run(...keys.map((key) => row[key]));
  return id;
}

describe("points economy schema (migration 006)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("makes tasks.points nullable with no forced default", async () => {
    const info = await columnInfo("tasks", "points");
    expect(info.data_type).toBe("integer");
    expect(info.is_nullable).toBe("YES");
    expect(info.column_default).toBeNull();
  });

  it("adds the membership, job and review columns with their defaults", async () => {
    const memberships = await columns("memberships");
    expect(memberships).toEqual(expect.arrayContaining(["points_bonus_pct", "last_waive_uncompletion_penalty"]));
    expect((await columnInfo("memberships", "points_bonus_pct")).column_default).toBe("0");
    expect((await columnInfo("memberships", "points_bonus_pct")).is_nullable).toBe("NO");
    expect((await columnInfo("memberships", "last_waive_uncompletion_penalty")).column_default).toBe("0");

    const jobs = await columns("jobs");
    for (const column of ["assigned_by", "points_base", "points_adjustment", "points_bonus_pct", "completion_cycle"]) {
      expect(jobs).toContain(column);
    }
    expect((await columnInfo("jobs", "points_base")).column_default).toBe("0");
    expect((await columnInfo("jobs", "points_adjustment")).column_default).toBe("0");
    expect((await columnInfo("jobs", "points_bonus_pct")).column_default).toBe("0");
    expect((await columnInfo("jobs", "completion_cycle")).column_default).toBe("0");
    expect((await columnInfo("jobs", "assigned_by")).is_nullable).toBe("YES");

    expect(await columns("reviews")).toContain("decision_role");
  });

  it("creates the three tables and the settings defaults", async () => {
    const tables = (await getDb()!
      .prepare(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name IN
            ('points_ledger', 'household_points_settings', 'slate_task_user_adjustments')`,
      )
      .all()) as any[];
    expect(tables.map((row) => row.table_name).sort()).toEqual([
      "household_points_settings",
      "points_ledger",
      "slate_task_user_adjustments",
    ]);

    await seedHousehold("hh-points");
    await getDb()!.exec(migrationSql());

    const settings = (await getDb()!
      .prepare(`SELECT * FROM household_points_settings WHERE household_id = ?`)
      .get("hh-points")) as any;
    expect(settings).toMatchObject({
      points_enabled: true,
      leaderboard_enabled: true,
      fees_enabled: true,
      penalties_enabled: true,
      boost_enabled: true,
      negative_balance_enabled: true,
      negative_from_undos: true,
      negative_from_lost: true,
      uncompletion_penalty_enabled: true,
      full_forgiveness_enabled: false,
      assignment_fee_pct: 25,
      verification_fee_pct: 25,
      loss_penalty_pct: 25,
      uncompletion_worker_penalty_pct: 25,
      false_verification_penalty_pct: 100,
      self_assign_loss_extra_points: 1,
    });

    const adjustment = await columns("slate_task_user_adjustments");
    expect(adjustment.sort()).toEqual(["adjustment", "slate_task_id", "user_id"]);

    // Re-running seeds nothing extra.
    await getDb()!.exec(migrationSql());
    const count = (await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM household_points_settings WHERE household_id = ?`)
      .get("hh-points")) as any;
    expect(count.n).toBe(1);
  });

  it("creates the checks and index definitions", async () => {
    // The migration suite runs 007 after 006; apply it here too because earlier
    // cases re-exec 006 and would otherwise restore the old index.
    await getDb()!.exec(migration007Sql());

    expect(await checkClause("memberships_points_bonus_pct_check")).toContain("points_bonus_pct");
    expect(await checkClause("memberships_points_bonus_pct_check")).toContain("35");
    expect(await checkClause("jobs_points_bonus_pct_check")).toContain("points_bonus_pct");
    expect(await checkClause("points_ledger_kind_check")).toContain("work");
    expect(await checkClause("points_ledger_kind_check")).toContain("forgiveness");
    expect(await checkClause("reviews_decision_role_check")).toContain("helper");
    expect(await checkClause("reviews_decision_role_check")).toContain("system");

    const householdIndex = await indexDef("idx_points_ledger_household_user_created");
    expect(householdIndex).toContain("(household_id, user_id, created_at)");

    const jobIndex = await indexDef("idx_points_ledger_job_kind_cycle");
    expect(jobIndex).toContain("UNIQUE");
    expect(jobIndex).toContain("(job_id, kind, cycle)");
    expect(jobIndex).toContain("job_id IS NOT NULL");
    expect(jobIndex).toContain("verification");
    expect(jobIndex).toContain("verification_reversal");
    // 007: forgiveness/amnesty/adjustment are not job-scoped, so they must be
    // exempt from the job uniqueness (plan §5).
    expect(jobIndex).toContain("amnesty");
    expect(jobIndex).toContain("forgiveness");
    expect(jobIndex).toContain("adjustment");

    const reviewIndex = await indexDef("idx_points_ledger_review_kind");
    expect(reviewIndex).toContain("UNIQUE");
    expect(reviewIndex).toContain("(review_id, kind)");
    expect(reviewIndex).toContain("review_id IS NOT NULL");
  });

  it("scopes the verification uniqueness to the review, not the job", async () => {
    await seedHousehold("hh-ledger");

    const insert = (id: string, kind: string, jobId: string | null, reviewId: string | null) =>
      getDb()!
        .prepare(
          `INSERT INTO points_ledger (id, household_id, user_id, job_id, review_id, kind, points, cycle)
           VALUES (?, 'hh-ledger', 'u-ledger', ?, ?, ?, 1, 0)`,
        )
        .run(id, jobId, reviewId, kind);

    // A job-scoped kind is still one row per (job, kind, cycle).
    await insert("pl-work-1", "work", "job-1", null);
    await expect(insert("pl-work-2", "work", "job-1", null)).rejects.toThrow();

    // Two decisions on one job/cycle are two reviews, so both fees land.
    await insert("pl-ver-1", "verification", "job-1", "rev-1");
    await insert("pl-ver-2", "verification", "job-1", "rev-2");
    const count = (await getDb()!
      .prepare(
        `SELECT count(*)::int AS n FROM points_ledger
          WHERE job_id = 'job-1' AND kind = 'verification'`,
      )
      .get()) as any;
    expect(count.n).toBe(2);

    // The same review cannot pay twice.
    await expect(insert("pl-ver-3", "verification", "job-1", "rev-1")).rejects.toThrow();
  });

  it("exempts non-job-scoped kinds and re-applies 007 idempotently", async () => {
    // 007 is a drop/create, so applying it twice must be safe. Apply it here so
    // an earlier 006 re-run cannot leave the old index in place.
    await getDb()!.exec(migration007Sql());
    await getDb()!.exec(migration007Sql());

    await seedHousehold("hh-ledger-007");
    const insert = (id: string, kind: string) =>
      getDb()!
        .prepare(
          `INSERT INTO points_ledger (id, household_id, user_id, job_id, kind, points, cycle)
           VALUES (?, 'hh-ledger-007', 'u-ledger', 'job-007', ?, 1, 0)`,
        )
        .run(id, kind);

    // Several offsets against the same job/cycle are legitimate.
    await insert("pl-forgive-1", "forgiveness");
    await insert("pl-forgive-2", "forgiveness");
    await insert("pl-amnesty-1", "amnesty");
    await insert("pl-amnesty-2", "amnesty");

    // A job-scoped kind is still unique per (job, kind, cycle).
    await insert("pl-assign-1", "assignment");
    await expect(insert("pl-assign-2", "assignment")).rejects.toThrow();

    const index = await indexDef("idx_points_ledger_job_kind_cycle");
    expect(index).toContain("UNIQUE");
    expect(index).toContain("job_id IS NOT NULL");
    expect(index).toContain("amnesty");
    expect(index).toContain("forgiveness");
    expect(index).toContain("adjustment");
  });

  it("rejects values the plan forbids", async () => {
    await seedHousehold("hh-points");
    await seedUser("u-points");
    await seedMembership("m-points", "hh-points", "u-points", "parent", 0);
    await seedList("l-points", "hh-points");
    await getDb()!.exec(migrationSql());

    await expect(
      getDb()!.prepare(`UPDATE memberships SET points_bonus_pct = 36 WHERE id = 'm-points'`).run(),
    ).rejects.toThrow();

    await expect(
      getDb()!
        .prepare(`UPDATE household_points_settings SET assignment_fee_pct = 101 WHERE household_id = 'hh-points'`)
        .run(),
    ).rejects.toThrow();

    await expect(
      getDb()!
        .prepare(
          `INSERT INTO points_ledger (id, household_id, user_id, kind, points)
           VALUES ('pl-bad', 'hh-points', 'u-points', 'bogus', 1)`,
        )
        .run(),
    ).rejects.toThrow();

    await expect(
      getDb()!
        .prepare(
          `INSERT INTO jobs (id, list_id, name, points, points_bonus_pct)
           VALUES ('j-bad', 'l-points', 'Bad', 1, 36)`,
        )
        .run(),
    ).rejects.toThrow();

    await expect(
      seedReview({ decision_role: "nobody" }),
    ).rejects.toThrow();
  });

  it("backfills done work and opening balances, and is idempotent", async () => {
    await seedHousehold("hh-points");
    await seedUser("u-worker");
    await seedUser("u-idle");
    await seedMembership("m-worker", "hh-points", "u-worker", "child", 10);
    await seedMembership("m-idle", "hh-points", "u-idle", "child", 0);
    await seedList("l-points", "hh-points");
    await seedDoneJob("j-done", "l-points", "u-worker", 7);

    await getDb()!.exec(migrationSql());

    const rows = (await getDb()!
      .prepare(
        `SELECT kind, user_id, job_id, points, cycle, source FROM points_ledger
          WHERE household_id = ? ORDER BY kind`,
      )
      .all("hh-points")) as any[];
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.kind === "work")).toMatchObject({
      user_id: "u-worker",
      job_id: "j-done",
      points: 7,
      cycle: 0,
      source: "backfill",
    });
    expect(rows.find((row) => row.kind === "adjustment")).toMatchObject({
      user_id: "u-worker",
      points: 3,
      cycle: 0,
      source: "backfill",
    });

    const total = (await getDb()!
      .prepare(`SELECT sum(points)::int AS n FROM points_ledger WHERE household_id = ? AND user_id = ?`)
      .get("hh-points", "u-worker")) as any;
    expect(total.n).toBe(10);

    const idle = (await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM points_ledger WHERE household_id = ? AND user_id = ?`)
      .get("hh-points", "u-idle")) as any;
    expect(idle.n).toBe(0);

    const job = (await getDb()!.prepare(`SELECT points_base FROM jobs WHERE id = 'j-done'`).get()) as any;
    expect(job.points_base).toBe(7);

    // A post-migration snapshot is not re-priced by a later run.
    await getDb()
      .prepare(`UPDATE jobs SET points_base = 5, points_adjustment = 1, points = 9 WHERE id = 'j-done'`)
      .run();

    await getDb()!.exec(migrationSql());
    await getDb()!.exec(migrationSql());

    const after = (await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM points_ledger WHERE household_id = ?`)
      .get("hh-points")) as any;
    expect(after.n).toBe(2);
    const base = (await getDb()!.prepare(`SELECT points_base FROM jobs WHERE id = 'j-done'`).get()) as any;
    expect(base.points_base).toBe(5);
  });

  it("backfills decision roles and user-id sources, once", async () => {
    await seedHousehold("hh-points");
    for (const id of ["u-leader", "u-helper", "u-other"]) {
      await seedUser(id);
    }
    await seedMembership("m-leader", "hh-points", "u-leader", "parent", 0);
    await seedMembership("m-helper", "hh-points", "u-helper", "helper", 0);
    await seedMembership("m-other", "hh-points", "u-other", "child", 0);

    const leader = await seedReview({ status: "approved", decision_source: "leader", reviewer_id: "u-leader" });
    const helper = await seedReview({ status: "approved", decision_source: "leader", reviewer_id: "u-helper" });
    const owner = await seedReview({ status: "approved", decision_source: "owner", reviewer_id: "u-other" });
    const requester = await seedReview({ status: "rejected", decision_source: "requester", reviewer_id: "u-other" });
    const system = await seedReview({ status: "cancelled", decision_source: "system", reviewer_id: null });
    const orphan = await seedReview({ status: "expired", decision_source: null, reviewer_id: null });
    const orphanOwner = await seedReview({ status: "approved", decision_source: "owner", reviewer_id: null });
    // A legacy system label can still carry a reviewer id; the backfill must
    // clear it so source and reviewer agree.
    const systemWithReviewer = await seedReview({
      status: "approved",
      decision_source: "system",
      reviewer_id: "u-other",
    });
    // Pending rows are not provenance yet: they must stay NULL until decided.
    const pendingPlain = await seedReview({ status: "pending", decision_source: null, reviewer_id: null });
    const pendingSpurious = await seedReview({
      status: "pending",
      decision_source: "leader",
      reviewer_id: "u-leader",
    });

    await getDb()!.exec(migrationSql());

    const byId = async (id: string) =>
      (await getDb()!
        .prepare(`SELECT status, decision_role, decision_source, reviewer_id FROM reviews WHERE id = ?`)
        .get(id)) as any;

    expect(await byId(leader)).toMatchObject({ decision_role: "leader", decision_source: "u-leader" });
    expect(await byId(helper)).toMatchObject({ decision_role: "helper", decision_source: "u-helper" });
    expect(await byId(owner)).toMatchObject({ decision_role: "owner", decision_source: "u-other" });
    expect(await byId(requester)).toMatchObject({ decision_role: "requester", decision_source: "u-other" });
    expect(await byId(system)).toMatchObject({
      decision_role: "system",
      decision_source: null,
      reviewer_id: null,
    });
    expect(await byId(orphan)).toMatchObject({
      decision_role: "system",
      decision_source: null,
      reviewer_id: null,
    });
    // No reviewer means no human to name, whatever the old label said.
    expect(await byId(orphanOwner)).toMatchObject({
      decision_role: "system",
      decision_source: null,
      reviewer_id: null,
    });
    expect(await byId(systemWithReviewer)).toMatchObject({
      decision_role: "system",
      decision_source: null,
      reviewer_id: null,
    });
    expect(await byId(pendingPlain)).toMatchObject({
      decision_role: null,
      decision_source: null,
      reviewer_id: null,
    });
    // A pending row is left exactly as it was, even with nonsense provenance.
    expect(await byId(pendingSpurious)).toMatchObject({
      decision_role: null,
      decision_source: "leader",
      reviewer_id: "u-leader",
    });

    // A re-run leaves an already-decided row alone and never touches a pending one.
    await getDb()!.exec(migrationSql());
    expect(await byId(helper)).toMatchObject({ decision_role: "helper", decision_source: "u-helper" });
    expect(await byId(orphan)).toMatchObject({ decision_role: "system", decision_source: null, reviewer_id: null });
    expect(await byId(pendingPlain)).toMatchObject({ decision_role: null, decision_source: null });
    expect(await byId(pendingSpurious)).toMatchObject({
      decision_role: null,
      decision_source: "leader",
      reviewer_id: "u-leader",
    });
  });
});
