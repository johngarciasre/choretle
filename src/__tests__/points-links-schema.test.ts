/**
 * P5a of the points economy: migration 008 transaction links.
 *
 * Schema + backfill assertions. As with the 006 suite, the migration has
 * already auto-run at DB init, so "first application" is simulated by seeding
 * the pre-link shape and re-running the file. Re-running is the contract.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";

const MIGRATION = path.join(process.cwd(), "db", "migrations", "008_points_ledger_links.sql");

function migrationSql(): string {
  return fs.readFileSync(MIGRATION, "utf8");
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

async function seedHousehold(id: string): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO households (id, name, slug) VALUES (?, ?, ?)`)
    .run(id, id, id);
}

let seq = 0;
async function linkRow(overrides: Record<string, any>): Promise<string> {
  seq += 1;
  const id = overrides.id ?? `pl-link-${seq}`;
  const row: Record<string, any> = {
    id,
    household_id: "hh-links",
    user_id: "u-links",
    kind: "work",
    points: 1,
    cycle: 0,
    ...overrides,
  };
  const keys = Object.keys(row);
  await getDb()!
    .prepare(`INSERT INTO points_ledger (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
    .run(...keys.map((key) => row[key]));
  return id;
}

async function row(id: string): Promise<any> {
  return await getDb()!.prepare(`SELECT * FROM points_ledger WHERE id = ?`).get(id);
}

async function links(): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT from_id, to_id, relation FROM points_ledger_links ORDER BY from_id, to_id, relation`)
    .all()) as any[];
}

describe("points ledger links (migration 008)", () => {
  beforeEach(async () => {
    await resetDb();
    await seedHousehold("hh-links");
  });

  it("adds the backref column, link table, primary key and index", async () => {
    expect(await columns("points_ledger")).toContain("previous_transaction_id");
    const info = await columnInfo("points_ledger", "previous_transaction_id");
    expect(info.data_type).toBe("text");
    expect(info.is_nullable).toBe("YES");
    expect(info.column_default).toBeNull();

    expect((await columns("points_ledger_links")).sort()).toEqual(["from_id", "relation", "to_id"]);

    const pk = (await getDb()!
      .prepare(
        `SELECT pg_get_constraintdef(c.oid) AS def
           FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
          WHERE t.relname = 'points_ledger_links' AND c.contype = 'p'`,
      )
      .get()) as any;
    expect(pk.def).toContain("PRIMARY KEY (from_id, to_id, relation)");

    expect(await indexDef("idx_points_ledger_links_to")).toContain("(to_id)");

    const rls = (await getDb()!
      .prepare(`SELECT relrowsecurity FROM pg_class WHERE relname = 'points_ledger_links'`)
      .get()) as any;
    expect(rls.relrowsecurity).toBe(true);

    const policy = (await getDb()!
      .prepare(
        `SELECT qual, with_check FROM pg_policies
          WHERE tablename = 'points_ledger_links' AND policyname = 'points_ledger_links_tenant'`,
      )
      .get()) as any;
    expect(policy.qual).toContain("points_ledger");
    expect(policy.qual).toContain("from_id");
    expect(policy.qual).toContain("to_id");
    expect(policy.with_check).toContain("points_ledger");
    expect(policy.with_check).toContain("from_id");
    expect(policy.with_check).toContain("to_id");

    // A duplicate (from, to, relation) is rejected by the primary key.
    await linkRow({ id: "pl-c" });
    await getDb()!
      .prepare(
        `INSERT INTO points_ledger_links (from_id, to_id, relation)
         VALUES ('pl-c', 'pl-c', 'amnesty')`,
      )
      .run();
    await expect(
      getDb()!
        .prepare(
          `INSERT INTO points_ledger_links (from_id, to_id, relation)
           VALUES ('pl-c', 'pl-c', 'amnesty')`,
        )
        .run(),
    ).rejects.toThrow();
  });

  it("execs twice without changing the schema", async () => {
    await getDb()!.exec(migrationSql());
    await getDb()!.exec(migrationSql());
    expect(await columns("points_ledger")).toContain("previous_transaction_id");
    expect(await indexDef("idx_points_ledger_links_to")).toContain("(to_id)");
  });

  it("backfills reversals to their reversed row", async () => {
    const work = await linkRow({ id: "pl-work", kind: "work", job_id: "j-1", cycle: 0, user_id: "u-1", points: 5 });
    const workRev = await linkRow({
      id: "pl-work-rev",
      kind: "work_reversal",
      job_id: "j-1",
      cycle: 0,
      user_id: "u-1",
      points: -5,
    });
    const assignment = await linkRow({
      id: "pl-assign",
      kind: "assignment",
      source: "completion",
      job_id: "j-1",
      cycle: 0,
      user_id: "u-2",
      points: 2,
    });
    const assignmentRev = await linkRow({
      id: "pl-assign-rev",
      kind: "assignment_reversal",
      job_id: "j-1",
      cycle: 0,
      user_id: "u-2",
      points: -2,
    });
    const verification = await linkRow({
      id: "pl-ver",
      kind: "verification",
      job_id: "j-1",
      review_id: "r-1",
      cycle: 0,
      user_id: "u-3",
      points: 1,
    });
    const verificationRev = await linkRow({
      id: "pl-ver-rev",
      kind: "verification_reversal",
      job_id: "j-1",
      review_id: "r-1",
      cycle: 0,
      user_id: "u-3",
      points: -1,
    });

    await getDb()!.exec(migrationSql());

    expect((await row(workRev)).previous_transaction_id).toBe(work);
    expect((await row(assignmentRev)).previous_transaction_id).toBe(assignment);
    expect((await row(verificationRev)).previous_transaction_id).toBe(verification);
    expect((await row(work)).previous_transaction_id).toBeNull();
  });

  it("backfills automatic forgiveness to its single covered debit", async () => {
    const debit = await linkRow({
      id: "pl-auto-debit",
      kind: "loss_penalty",
      user_id: "u-1",
      job_id: "j-2",
      points: -3,
      covered_by: "pl-auto-forgive",
      covered_points: 3,
    });
    const forgiveness = await linkRow({
      id: "pl-auto-forgive",
      kind: "forgiveness",
      source: "auto_forgiveness",
      user_id: "u-1",
      job_id: "j-2",
      points: 3,
    });

    await getDb()!.exec(migrationSql());

    expect((await row(forgiveness)).previous_transaction_id).toBe(debit);
    expect(await links()).toEqual([]);
  });

  it("links an explicit amnesty to every covered debit, including a partial cover", async () => {
    const d1 = await linkRow({
      id: "pl-d1",
      kind: "loss_penalty",
      user_id: "u-1",
      points: -2,
      covered_by: "pl-amnesty",
      covered_points: 2,
    });
    const d2 = await linkRow({
      id: "pl-d2",
      kind: "loss_penalty",
      user_id: "u-1",
      points: -3,
      covered_by: "pl-amnesty",
      covered_points: 1,
    });
    await linkRow({
      id: "pl-amnesty",
      kind: "amnesty",
      user_id: "u-1",
      points: 3,
    });

    await getDb()!.exec(migrationSql());

    expect(await links()).toEqual([
      { from_id: "pl-amnesty", to_id: d1, relation: "amnesty" },
      { from_id: "pl-amnesty", to_id: d2, relation: "amnesty" },
    ]);
  });

  it("ignores a dangling covered_by and a non-auto forgiveness keeps its kind", async () => {
    const orphan = await linkRow({
      id: "pl-d-orphan",
      kind: "work_reversal",
      user_id: "u-1",
      points: -4,
      covered_by: "pl-missing",
      covered_points: 4,
    });
    const d = await linkRow({
      id: "pl-d-covered",
      kind: "work_reversal",
      user_id: "u-1",
      points: -4,
      covered_by: "pl-forgive",
      covered_points: 4,
    });
    await linkRow({ id: "pl-forgive", kind: "forgiveness", source: "full", user_id: "u-1", points: 4 });

    await getDb()!.exec(migrationSql());

    expect(await links()).toEqual([
      { from_id: "pl-forgive", to_id: d, relation: "forgiveness" },
    ]);
    expect((await row(orphan)).previous_transaction_id).toBeNull();
  });

  it("does not overwrite a backref a writer already set, and re-runs idempotently", async () => {
    const work = await linkRow({ id: "pl-work-2", kind: "work", job_id: "j-3", cycle: 0, user_id: "u-1", points: 5 });
    const workRev = await linkRow({
      id: "pl-work-rev-2",
      kind: "work_reversal",
      job_id: "j-3",
      cycle: 0,
      user_id: "u-1",
      points: -5,
      previous_transaction_id: "pl-explicit",
    });
    await linkRow({
      id: "pl-d3",
      kind: "loss_penalty",
      user_id: "u-1",
      points: -2,
      covered_by: "pl-amnesty-2",
      covered_points: 2,
    });
    await linkRow({ id: "pl-amnesty-2", kind: "amnesty", user_id: "u-1", points: 2 });

    await getDb()!.exec(migrationSql());
    await getDb()!.exec(migrationSql());

    expect((await row(workRev)).previous_transaction_id).toBe("pl-explicit");
    expect((await row(work)).previous_transaction_id).toBeNull();
    const all = await links();
    expect(all).toHaveLength(1);
    expect(all[0]).toEqual({ from_id: "pl-amnesty-2", to_id: "pl-d3", relation: "amnesty" });
  });
});
