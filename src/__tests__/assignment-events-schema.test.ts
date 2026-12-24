/**
 * P1 fix: migration 012, `assignment_events`, and the `jobs` trigger that is
 * its only writer.
 *
 * The migration has already auto-run at DB init, so "application" is simulated
 * by re-execing the file. Schema, index, grants, RLS and trigger behaviour are
 * pinned here. Trigger writes run against the same seeded household/list; tests
 * execute as the owner (no tenant scope) so RLS does not hide the rows.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "@/__tests__/integration/harness";
import { addHouseholdMember, createListFixture, signInAndGetHousehold } from "@/__tests__/integration/fixtures";

const MIGRATION_012 = path.join(process.cwd(), "db", "migrations", "012_assignment_events.sql");

function readMigration(): string {
  return fs.readFileSync(MIGRATION_012, "utf8");
}

async function columns(table: string): Promise<string[]> {
  const rows = (await getDb()
    .prepare(`SELECT column_name FROM information_schema.columns WHERE table_name = ?`)
    .all(table)) as any[];
  return rows.map((row) => row.column_name).sort();
}

async function columnInfo(table: string, column: string): Promise<any> {
  return await getDb()
    .prepare(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_name = ? AND column_name = ?`,
    )
    .get(table, column);
}

async function indexNames(table: string): Promise<string[]> {
  const rows = (await getDb()
    .prepare(`SELECT indexname FROM pg_indexes WHERE tablename = ?`)
    .all(table)) as any[];
  return rows.map((row) => row.indexname).sort();
}

async function rlsEnabled(table: string): Promise<boolean> {
  const row = (await getDb()
    .prepare(`SELECT relrowsecurity FROM pg_class WHERE relname = ?`)
    .get(table)) as any;
  return row?.relrowsecurity === true;
}

async function policy(table: string, name: string): Promise<any> {
  return await getDb()
    .prepare(`SELECT qual, with_check FROM pg_policies WHERE tablename = ? AND policyname = ?`)
    .get(table, name);
}

async function grants(table: string): Promise<string[]> {
  const rows = (await getDb()
    .prepare(
      `SELECT privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'choretle_app' AND table_name = ?
        ORDER BY privilege_type`,
    )
    .all(table)) as any[];
  return rows.map((row) => row.privilege_type);
}

async function triggerNames(table: string): Promise<string[]> {
  const rows = (await getDb()
    .prepare(`SELECT tgname FROM pg_trigger WHERE tgrelid = ?::regclass AND NOT tgisinternal`)
    .all(table)) as any[];
  return rows.map((row) => row.tgname).sort();
}

async function countEvents(): Promise<number> {
  const row = (await getDb().prepare(`SELECT count(*)::int AS n FROM assignment_events`).get()) as any;
  return row.n;
}

async function events(): Promise<any[]> {
  return (await getDb()
    .prepare(`SELECT * FROM assignment_events ORDER BY created_at, id`)
    .all()) as any[];
}

async function seedHouseholdAndList(
  householdId = "hh-events",
  listId = "list-events",
): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO households (id, name, slug, timezone) VALUES (?, ?, ?, 'UTC')`)
    .run(householdId, householdId, householdId);
  await getDb()!
    .prepare(
      `INSERT INTO lists (id, slate_id, household_id, name, start_date, period, status)
       VALUES (?, 'slate-events', ?, 'Events list', '2026-03-02T00:00:00.000Z', 'day', 'active')`,
    )
    .run(listId, householdId);
}

async function seedJob(
  id: string,
  {
    listId = "list-events",
    assignedTo = null as string | null,
    assignedBy = null as string | null,
    status = "todo",
  } = {},
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO jobs (id, list_id, assigned_to, assigned_by, name, points, status)
       VALUES (?, ?, ?, ?, ?, 2, ?)`,
    )
    .run(id, listId, assignedTo, assignedBy, id, status);
}

describe("assignment events schema (migration 012)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("creates the table with the specified columns and defaults", async () => {
    expect(await columns("assignment_events")).toEqual([
      "assigned_by",
      "assigned_to",
      "created_at",
      "household_id",
      "id",
      "job_id",
    ]);

    for (const column of ["id", "household_id", "job_id", "assigned_to", "assigned_by"]) {
      expect((await columnInfo("assignment_events", column)).is_nullable).toBe("NO");
    }
    const createdAt = await columnInfo("assignment_events", "created_at");
    expect(createdAt.data_type).toBe("timestamp with time zone");
    expect(createdAt.is_nullable).toBe("NO");
    expect(createdAt.column_default).toContain("now()");
  });

  it("adds the (household, assigner, created_at) index", async () => {
    expect(await indexNames("assignment_events")).toContain(
      "idx_assignment_events_household_user_created",
    );
  });

  it("grants the app role all four privileges and the plain tenant policy", async () => {
    expect(await grants("assignment_events")).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    expect(await rlsEnabled("assignment_events")).toBe(true);

    const row = await policy("assignment_events", "assignment_events_tenant");
    expect(row).toBeTruthy();
    expect(row.qual).toContain("household_id");
    expect(row.qual).toContain("app.household_id");
    expect(row.with_check).toContain("household_id");
    expect(row.with_check).toContain("app.household_id");
  });

  it("installs exactly one jobs trigger", async () => {
    expect(await triggerNames("jobs")).toEqual(["jobs_record_assignment_event"]);
  });

  it("execs twice without error and keeps one trigger and the table", async () => {
    await getDb()!.exec(readMigration());
    await getDb()!.exec(readMigration());
    expect(await columns("assignment_events")).toContain("assigned_by");
    expect(await indexNames("assignment_events")).toContain(
      "idx_assignment_events_household_user_created",
    );
    expect(await triggerNames("jobs")).toEqual(["jobs_record_assignment_event"]);
  });

  it("resetDb empties assignment_events", async () => {
    await seedHouseholdAndList();
    await seedJob("job-reset", { assignedTo: "u-a", assignedBy: "u-p" });
    expect(await countEvents()).toBe(1);

    await resetDb();

    expect(await countEvents()).toBe(0);
  });

  it("records a create that names an assignee and assigner", async () => {
    await seedHouseholdAndList();

    await seedJob("job-create", { assignedTo: "u-kid", assignedBy: "u-parent" });

    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      household_id: "hh-events",
      job_id: "job-create",
      assigned_to: "u-kid",
      assigned_by: "u-parent",
    });
    expect(rows[0].id).toMatch(/^ae-/);
  });

  it("does not record a pool job or a system write", async () => {
    await seedHouseholdAndList();

    // A pool job: assigner known, assignee NULL.
    await seedJob("job-pool", { assignedTo: null, assignedBy: "u-parent" });
    // A system write: assignee known, no human assigner.
    await seedJob("job-system", { assignedTo: "u-kid", assignedBy: null });

    expect(await countEvents()).toBe(0);
  });

  it("does not record a status/points-only update", async () => {
    await seedHouseholdAndList();
    await seedJob("job-status", { assignedTo: "u-kid", assignedBy: "u-parent" });
    expect(await countEvents()).toBe(1);

    await getDb()!
      .prepare(`UPDATE jobs SET status = 'doing', points = 9, updated_at = now() WHERE id = ?`)
      .run("job-status");
    // Even an UPDATE that names the columns but writes the same assignee/assigner
    // must not duplicate the action.
    await getDb()!
      .prepare(
        `UPDATE jobs SET assigned_to = assigned_to, assigned_by = assigned_by WHERE id = ?`,
      )
      .run("job-status");

    expect(await countEvents()).toBe(1);
  });

  it("records a claim of an unassigned job", async () => {
    await seedHouseholdAndList();
    await seedJob("job-claim", { assignedTo: null, assignedBy: null });

    await getDb()!
      .prepare(`UPDATE jobs SET assigned_to = ?, assigned_by = ? WHERE id = ?`)
      .run("u-kid", "u-kid", "job-claim");

    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ assigned_to: "u-kid", assigned_by: "u-kid" });
  });

  it("records a reassignment as its own event, and not a release to NULL", async () => {
    await seedHouseholdAndList();
    await seedJob("job-move", { assignedTo: "u-a", assignedBy: "u-parent" });

    await getDb()!
      .prepare(`UPDATE jobs SET assigned_to = ? WHERE id = ?`)
      .run("u-b", "job-move");
    await getDb()!.prepare(`UPDATE jobs SET assigned_to = NULL WHERE id = ?`).run("job-move");

    const rows = await events();
    // Create + one reassignment; the release to NULL is not an assignment.
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.assigned_to)).toEqual(["u-a", "u-b"]);
    expect(rows.every((row) => row.assigned_by === "u-parent")).toBe(true);
  });
});

describe("assignment events: route plumbing", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("POST /api/jobs and PUT /api/jobs/[jobId] each write one event", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    const otherId = await addHouseholdMember(householdId, "child", "Other");

    const created = await harness.invokeHandler("/api/jobs", "POST", {
      listId,
      name: "Assignment events",
      points: 5,
      assignedTo: userId,
    });
    expect(created.status).toBe(200);

    const moved = await harness.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "doing", assignedTo: otherId },
      { jobId: created.body.id },
    );
    expect(moved.status).toBe(200);

    const rows = (await getDb()!
      .prepare(`SELECT assigned_to, assigned_by, job_id FROM assignment_events ORDER BY created_at, id`)
      .all()) as any[];
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.assigned_to)).toEqual([userId, otherId]);
    expect(rows.every((row) => row.assigned_by === userId)).toBe(true);
    expect(rows.every((row) => row.job_id === created.body.id)).toBe(true);
  });
});
