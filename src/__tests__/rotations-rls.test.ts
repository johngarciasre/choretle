/**
 * Migration 014: rotations follow their slate's household under RLS, and
 * schema_migrations is closed to tenant/Supabase API roles.
 *
 * The migration auto-runs at DB init; "application" is simulated by re-execing
 * the file, matching the other schema tests.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { runWithTenant } from "@/db/tenant";

const MIGRATION = path.join(process.cwd(), "db", "migrations", "014_rotations_rls.sql");

function migrationSql(): string {
  return fs.readFileSync(MIGRATION, "utf8");
}

async function rlsEnabled(table: string): Promise<boolean> {
  const row = (await getDb()
    .prepare(`SELECT relrowsecurity FROM pg_class WHERE relname = ?`)
    .get(table)) as any;
  return row?.relrowsecurity === true;
}

async function seedHousehold(id: string): Promise<void> {
  const db = getDb();
  await db.prepare(`insert into households (id, name, slug) values (?, ?, ?)`).run(id, id, id);
  await db
    .prepare(`insert into users (id, email, name) values (?, ?, ?)`)
    .run(`u-${id}`, `${id}@rls.test`, id);
  await db
    .prepare(`insert into slates (id, household_id, name) values (?, ?, ?)`)
    .run(`s-${id}`, id, id);
  await db
    .prepare(`insert into rotations (id, slate_id, user_id) values (?, ?, ?)`)
    .run(`r-${id}`, `s-${id}`, `u-${id}`);
}

describe("rotations and schema_migrations RLS (migration 014)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("enables RLS, scopes rotations through slates, and leaves schema_migrations policy-free", async () => {
    expect(await rlsEnabled("rotations")).toBe(true);
    expect(await rlsEnabled("schema_migrations")).toBe(true);

    const policy = (await getDb()
      .prepare(`SELECT qual, with_check FROM pg_policies WHERE tablename = ? AND policyname = ?`)
      .get("rotations", "rotations_tenant")) as any;
    expect(policy).toBeTruthy();
    expect(policy.qual).toContain("app.household_id");
    expect(policy.qual).toContain("slates");
    expect(policy.with_check).toContain("app.household_id");
    expect(policy.with_check).toContain("slates");

    const schemaMigrationPolicies = (await getDb()
      .prepare(`SELECT policyname FROM pg_policies WHERE tablename = ?`)
      .all("schema_migrations")) as any[];
    expect(schemaMigrationPolicies).toEqual([]);
  });

  it("filters unfiltered reads and refuses cross-household rotation writes", async () => {
    await seedHousehold("hh-a");
    await seedHousehold("hh-b");

    // The owner sees both rows; the tenant role must not.
    const asOwner = (await getDb().prepare(`select id from rotations order by id`).all()) as {
      id: string;
    }[];
    expect(asOwner.map((row) => row.id)).toEqual(["r-hh-a", "r-hh-b"]);

    const rotations = (await runWithTenant("hh-a", () =>
      getDb().prepare(`select id from rotations order by id`).all(),
    )) as { id: string }[];
    expect(rotations.map((row) => row.id)).toEqual(["r-hh-a"]);

    // Another household's row cannot be updated or deleted even by id.
    const updated = await runWithTenant("hh-a", () =>
      getDb().prepare(`update rotations set holds_for = 99 where id = 'r-hh-b'`).run(),
    );
    expect(updated.rowCount).toBe(0);
    const deleted = await runWithTenant("hh-a", () =>
      getDb().prepare(`delete from rotations where id = 'r-hh-b'`).run(),
    );
    expect(deleted.rowCount).toBe(0);

    const untouched = (await getDb()
      .prepare(`select holds_for from rotations where id = 'r-hh-b'`)
      .get()) as { holds_for: number };
    expect(untouched.holds_for).toBe(1);

    // Pointing a rotation at another household's slate is refused by WITH CHECK.
    await expect(
      runWithTenant("hh-a", () =>
        getDb()
          .prepare(`insert into rotations (id, slate_id, user_id) values ('r-evil', 's-hh-b', 'u-hh-a')`)
          .run(),
      ),
    ).rejects.toThrow(/row-level security/);

    // Own-slate rotations still insert normally under the tenant role.
    await expect(
      runWithTenant("hh-a", () =>
        getDb()
          .prepare(`insert into rotations (id, slate_id, user_id) values ('r-ok', 's-hh-a', 'u-hh-b')`)
          .run(),
      ),
    ).resolves.toMatchObject({ rowCount: 1 });

    // schema_migrations is invisible to a tenant session but readable by the
    // migration runner/owner.
    const ownerMigrations = (await getDb()
      .prepare(`select version from schema_migrations`)
      .all()) as { version: string }[];
    expect(ownerMigrations.length).toBeGreaterThan(0);
    const tenantMigrations = await runWithTenant("hh-a", () =>
      getDb().prepare(`select version from schema_migrations`).all(),
    );
    expect(tenantMigrations).toEqual([]);
  });

  it("re-execs without error and keeps the policy", async () => {
    await getDb()!.exec(migrationSql());
    await getDb()!.exec(migrationSql());

    const policies = (await getDb()
      .prepare(`SELECT count(*)::int AS n FROM pg_policies WHERE tablename = ? AND policyname = ?`)
      .get("rotations", "rotations_tenant")) as { n: number };
    expect(policies.n).toBe(1);
  });
});
