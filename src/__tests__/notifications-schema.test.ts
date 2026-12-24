/**
 * P0 of the notifications plan: migration 009.
 *
 * The migration has already auto-run at DB init, so "application" is simulated
 * by re-execing the file; re-running is the contract. Schema, indexes, RLS,
 * grants and the reset list are pinned here.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";

const MIGRATION = path.join(process.cwd(), "db", "migrations", "009_notifications.sql");

function migrationSql(): string {
  return fs.readFileSync(MIGRATION, "utf8");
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

async function indexDef(name: string): Promise<string> {
  const row = (await getDb()
    .prepare(`SELECT indexdef FROM pg_indexes WHERE indexname = ?`)
    .get(name)) as any;
  return row?.indexdef ?? "";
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

async function count(table: string): Promise<number> {
  const row = (await getDb().prepare(`SELECT count(*)::int AS n FROM ${table}`).get()) as any;
  return row.n;
}

describe("notifications schema (migration 009)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("creates both tables with the specified columns and defaults", async () => {
    expect(await columns("notification_events")).toEqual([
      "actor_user_id",
      "created_at",
      "dedupe_key",
      "household_id",
      "id",
      "payload",
      "request_id",
      "type",
    ]);
    expect(await columns("notifications")).toEqual([
      "created_at",
      "event_id",
      "household_id",
      "id",
      "read_at",
      "recipient_user_id",
      "request_id",
    ]);

    const payload = await columnInfo("notification_events", "payload");
    expect(payload.data_type).toBe("jsonb");
    expect(payload.is_nullable).toBe("NO");
    expect(payload.column_default).toContain("'{}'::jsonb");

    expect((await columnInfo("notification_events", "actor_user_id")).is_nullable).toBe("YES");
    expect((await columnInfo("notification_events", "dedupe_key")).is_nullable).toBe("YES");
    expect((await columnInfo("notifications", "read_at")).is_nullable).toBe("YES");

    for (const [table, column] of [
      ["notification_events", "created_at"],
      ["notifications", "created_at"],
    ]) {
      const info = await columnInfo(table, column);
      expect(info.data_type).toBe("timestamp with time zone");
      expect(info.column_default).toContain("now()");
    }
  });

  it("creates the four indexes including both partial predicates", async () => {
    expect(await indexDef("idx_notification_events_household")).toContain(
      "(household_id, created_at DESC)",
    );

    const dedupe = await indexDef("idx_notification_events_dedupe");
    expect(dedupe).toContain("UNIQUE INDEX");
    expect(dedupe).toContain("(household_id, dedupe_key)");
    expect(dedupe).toContain("WHERE (dedupe_key IS NOT NULL)");

    expect(await indexDef("idx_notifications_inbox")).toContain(
      "(household_id, recipient_user_id, created_at DESC)",
    );
    const unread = await indexDef("idx_notifications_unread");
    expect(unread).toContain("(recipient_user_id)");
    expect(unread).toContain("WHERE (read_at IS NULL)");
  });

  it("enables RLS and adds the plain household policy to both tables", async () => {
    expect(await rlsEnabled("notification_events")).toBe(true);
    expect(await rlsEnabled("notifications")).toBe(true);

    for (const [table, name] of [
      ["notification_events", "notification_events_tenant"],
      ["notifications", "notifications_tenant"],
    ]) {
      const row = await policy(table, name);
      expect(row).toBeTruthy();
      expect(row.qual).toContain("household_id");
      expect(row.qual).toContain("app.household_id");
      expect(row.with_check).toContain("household_id");
      expect(row.with_check).toContain("app.household_id");
    }
  });

  it("grants the app role all four privileges on both tables", async () => {
    for (const table of ["notification_events", "notifications"]) {
      expect(await grants(table)).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    }
  });

  it("execs twice without error and keeps the same schema", async () => {
    await getDb()!.exec(migrationSql());
    await getDb()!.exec(migrationSql());
    expect(await columns("notification_events")).toContain("dedupe_key");
    expect(await indexDef("idx_notification_events_dedupe")).toContain(
      "WHERE (dedupe_key IS NOT NULL)",
    );
  });

  it("resetDb empties both tables", async () => {
    await getDb()!
      .prepare(
        `INSERT INTO notification_events (id, household_id, type) VALUES ('nev-x', 'hh-x', 'job_auto_approved')`,
      )
      .run();
    await getDb()!
      .prepare(
        `INSERT INTO notifications (id, event_id, household_id, recipient_user_id)
         VALUES ('ntf-x', 'nev-x', 'hh-x', 'u-x')`,
      )
      .run();

    expect(await count("notification_events")).toBe(1);
    expect(await count("notifications")).toBe(1);

    await resetDb();

    expect(await count("notification_events")).toBe(0);
    expect(await count("notifications")).toBe(0);
  });
});
