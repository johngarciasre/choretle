/**
 * P0 of the seasons & awards plan: migration 010.
 *
 * The migration has already auto-run at DB init, so "application" is simulated
 * by re-execing the file; re-running is the contract. Schema, constraints, RLS,
 * grants and the guarded backfill are pinned here.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { addDaysToLocalDate, todayIn } from "@/lib/schedule";

const MIGRATION_010 = path.join(process.cwd(), "db", "migrations", "010_seasons_awards.sql");
const MIGRATION_011 = path.join(process.cwd(), "db", "migrations", "011_seasons_awards_p1.sql");

function readMigration(file: string): string {
  return fs.readFileSync(file, "utf8");
}

/**
 * Re-apply the seasons & awards migrations in order.
 *
 * 010 originally added the `(period_id, user_id)` unique key; 011 replaces it
 * with `(period_id, user_id, award)`. Executing 010 alone after 011 would put
 * the old key back, so every re-run here — and a fresh application — goes
 * through both files.
 */
async function execSeasonsAwards(): Promise<void> {
  await getDb()!.exec(readMigration(MIGRATION_010));
  await getDb()!.exec(readMigration(MIGRATION_011));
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

async function constraintType(table: string, name: string): Promise<string | undefined> {
  const row = (await getDb()
    .prepare(
      `SELECT constraint_type FROM information_schema.table_constraints
        WHERE table_name = ? AND constraint_name = ?`,
    )
    .get(table, name)) as any;
  return row?.constraint_type;
}

async function checkClause(name: string): Promise<string> {
  const row = (await getDb()
    .prepare(`SELECT check_clause FROM information_schema.check_constraints WHERE constraint_name = ?`)
    .get(name)) as any;
  return row?.check_clause ?? "";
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

async function count(table: string, where = ""): Promise<number> {
  const row = (await getDb()
    .prepare(`SELECT count(*)::int AS n FROM ${table} ${where}`)
    .get()) as any;
  return row.n;
}

async function seedHousehold(id: string, timezone: string): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO households (id, name, slug, timezone) VALUES (?, ?, ?, ?)`)
    .run(id, id, id, timezone);
}

async function seedSettings(
  householdId: string,
  awardsEnabled: boolean,
  seasonLengthWeeks = 2,
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO household_points_settings
         (household_id, awards_enabled, season_length_weeks)
       VALUES (?, ?, ?)`,
    )
    .run(householdId, awardsEnabled, seasonLengthWeeks);
}

describe("seasons & awards schema (migration 010)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("creates the three tables with the specified columns and defaults", async () => {
    expect(await columns("award_periods")).toEqual([
      "closed_at",
      "ends_on",
      "household_id",
      "id",
      "season_index",
      "starts_on",
    ]);
    expect(await columns("award_results")).toEqual([
      "award",
      "household_id",
      "id",
      "net_points",
      "period_id",
      "rank",
      "tasks_completed",
      "user_id",
    ]);
    expect(await columns("coupons")).toEqual([
      "household_id",
      "id",
      "kind",
      "label",
      "period_id",
      "used_at",
      "used_by",
      "user_id",
    ]);

    expect((await columnInfo("award_periods", "closed_at")).is_nullable).toBe("YES");
    expect((await columnInfo("award_results", "rank")).is_nullable).toBe("YES");
    for (const column of ["period_id", "used_at", "used_by"]) {
      expect((await columnInfo("coupons", column)).is_nullable).toBe("YES");
    }
  });

  it("adds the four settings columns with their defaults", async () => {
    expect(await columns("household_points_settings")).toEqual(
      expect.arrayContaining([
        "awards_enabled",
        "unicorn_enabled",
        "coupons_enabled",
        "season_length_weeks",
      ]),
    );

    for (const column of ["awards_enabled", "unicorn_enabled", "coupons_enabled"]) {
      const info = await columnInfo("household_points_settings", column);
      expect(info.data_type).toBe("boolean");
      expect(info.is_nullable).toBe("NO");
      expect(info.column_default).toBe("true");
    }
    const weeks = await columnInfo("household_points_settings", "season_length_weeks");
    expect(weeks.data_type).toBe("integer");
    expect(weeks.is_nullable).toBe("NO");
    expect(weeks.column_default).toBe("2");
  });

  it("keeps a positive season length check and the new three-column unique key", async () => {
    expect(await checkClause("household_points_settings_season_length_weeks_check")).toContain(
      "season_length_weeks >= 1",
    );
    expect(
      await constraintType("award_periods", "award_periods_household_id_season_index_key"),
    ).toBe("UNIQUE");
    expect(
      await constraintType("award_results", "award_results_period_id_user_id_award_key"),
    ).toBe("UNIQUE");
    // The old two-column key must be gone; it is what forbade a champion from
    // also holding the Unicorn award.
    expect(await constraintType("award_results", "award_results_period_id_user_id_key")).toBe(
      undefined,
    );
  });

  it("grants the app role all four privileges on all three tables", async () => {
    for (const table of ["award_periods", "award_results", "coupons"]) {
      expect(await grants(table)).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    }
  });

  it("enables RLS and adds the plain household policy to all three tables", async () => {
    for (const table of ["award_periods", "award_results", "coupons"]) {
      expect(await rlsEnabled(table)).toBe(true);
    }

    for (const [table, name] of [
      ["award_periods", "award_periods_tenant"],
      ["award_results", "award_results_tenant"],
      ["coupons", "coupons_tenant"],
    ]) {
      const row = await policy(table, name);
      expect(row).toBeTruthy();
      expect(row.qual).toContain("household_id");
      expect(row.qual).toContain("app.household_id");
      expect(row.with_check).toContain("household_id");
      expect(row.with_check).toContain("app.household_id");
    }
  });

  it("execs twice without error and keeps the new schema", async () => {
    await execSeasonsAwards();
    await execSeasonsAwards();
    expect(await columns("award_periods")).toContain("season_index");
    expect(
      await constraintType("award_periods", "award_periods_household_id_season_index_key"),
    ).toBe("UNIQUE");
    expect(
      await constraintType("award_results", "award_results_period_id_user_id_award_key"),
    ).toBe("UNIQUE");
    expect(await constraintType("award_results", "award_results_period_id_user_id_key")).toBe(
      undefined,
    );
    expect(await checkClause("household_points_settings_season_length_weeks_check")).toContain(
      "season_length_weeks >= 1",
    );

    // 011 itself must be re-runnable in isolation: dropping both keys before
    // adding the new one is what makes a double exec harmless.
    await getDb()!.exec(readMigration(MIGRATION_011));
    expect(
      await constraintType("award_results", "award_results_period_id_user_id_award_key"),
    ).toBe("UNIQUE");
  });

  it("backfills one open season for an enabled household, household-local and inclusive", async () => {
    const tz = "Asia/Tokyo";
    await seedHousehold("hh-awards-on", tz);
    await seedSettings("hh-awards-on", true, 2);

    await execSeasonsAwards();

    const rows = (await getDb()
      .prepare(`SELECT * FROM award_periods WHERE household_id = ?`)
      .all("hh-awards-on")) as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "ap-backfill-hh-awards-on",
      season_index: 1,
      closed_at: null,
    });

    const startsOn = todayIn(tz);
    expect(rows[0].starts_on).toBe(startsOn);
    expect(rows[0].ends_on).toBe(addDaysToLocalDate(startsOn, 2 * 7 - 1));
    expect(rows[0].ends_on >= rows[0].starts_on).toBe(true);
  });

  it("does not backfill an awards-off household or one that already has an open season", async () => {
    await seedHousehold("hh-awards-off", "UTC");
    await seedSettings("hh-awards-off", false);
    await seedHousehold("hh-awards-open", "UTC");
    await seedSettings("hh-awards-open", true);
    await getDb()!
      .prepare(
        `INSERT INTO award_periods (id, household_id, season_index, starts_on, ends_on)
         VALUES ('ap-existing', 'hh-awards-open', 1, '2026-01-01', '2026-01-14')`,
      )
      .run();

    await execSeasonsAwards();

    expect(await count("award_periods", "WHERE household_id = 'hh-awards-off'")).toBe(0);
    const open = (await getDb()
      .prepare(`SELECT id FROM award_periods WHERE household_id = ?`)
      .all("hh-awards-open")) as any[];
    expect(open).toEqual([{ id: "ap-existing" }]);
  });

  it("does not duplicate the backfilled season on a second exec", async () => {
    await seedHousehold("hh-awards-repeat", "UTC");
    await seedSettings("hh-awards-repeat", true);

    await execSeasonsAwards();
    await execSeasonsAwards();

    expect(await count("award_periods", "WHERE household_id = 'hh-awards-repeat'")).toBe(1);
  });

  it("resetDb empties all three tables", async () => {
    await getDb()!
      .prepare(
        `INSERT INTO award_periods (id, household_id, season_index, starts_on, ends_on)
         VALUES ('ap-x', 'hh-x', 1, '2026-01-01', '2026-01-14')`,
      )
      .run();
    await getDb()!
      .prepare(
        `INSERT INTO award_results
           (id, period_id, household_id, user_id, net_points, tasks_completed, award)
         VALUES ('ar-x', 'ap-x', 'hh-x', 'u-x', 1, 1, 'participation')`,
      )
      .run();
    await getDb()!
      .prepare(
        `INSERT INTO coupons (id, household_id, user_id, kind, label)
         VALUES ('cp-x', 'hh-x', 'u-x', 'unicorn_time', 'Unicorn Time')`,
      )
      .run();

    expect(await count("award_periods")).toBe(1);
    expect(await count("award_results")).toBe(1);
    expect(await count("coupons")).toBe(1);

    await resetDb();

    expect(await count("award_periods")).toBe(0);
    expect(await count("award_results")).toBe(0);
    expect(await count("coupons")).toBe(0);
  });
});
