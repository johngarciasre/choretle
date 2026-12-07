/**
 * Observability P2: migration 013 adds `request_id` to the five record tables
 * and the A4 reverse-lookup indices.
 *
 * The migration has already auto-run at DB init, so "application" is simulated
 * by re-execing the file; re-running is the contract (as 009/010).
 */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";

const MIGRATION = path.join(process.cwd(), "db", "migrations", "013_request_ids.sql");

function migrationSql(): string {
  return fs.readFileSync(MIGRATION, "utf8");
}

const RECORD_TABLES = [
  "job_history",
  "points_ledger",
  "reviews",
  "notification_events",
  "notifications",
];

const REQUEST_ID_INDEXES = RECORD_TABLES.map((table) => `idx_${table}_request_id`);

const LOOKUP_INDEXES = [
  "idx_job_history_user_id",
  "idx_reviews_reviewer_id",
  "idx_reviews_requested_by",
  "idx_notification_events_actor_user_id",
];

async function columns(table: string): Promise<string[]> {
  const rows = (await getDb()
    .prepare(`SELECT column_name FROM information_schema.columns WHERE table_name = ?`)
    .all(table)) as any[];
  return rows.map((row) => row.column_name);
}

async function indexDef(name: string): Promise<string> {
  const row = (await getDb()
    .prepare(`SELECT indexdef FROM pg_indexes WHERE indexname = ?`)
    .get(name)) as any;
  return row?.indexdef ?? "";
}

describe("request-id schema (migration 013)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("adds a nullable request_id column to all five record tables", async () => {
    for (const table of RECORD_TABLES) {
      expect(await columns(table), table).toContain("request_id");
    }
  });

  it("creates the five request-id indexes", async () => {
    for (const name of REQUEST_ID_INDEXES) {
      expect(await indexDef(name), name).toContain("(request_id)");
    }
  });

  it("creates the A4 reverse-lookup indexes", async () => {
    expect(await indexDef("idx_job_history_user_id")).toContain("(user_id)");
    // user_id is nullable; the partial keeps system rows out of the index.
    expect(await indexDef("idx_job_history_user_id")).toContain("WHERE (user_id IS NOT NULL)");
    expect(await indexDef("idx_reviews_reviewer_id")).toContain("(reviewer_id)");
    expect(await indexDef("idx_reviews_requested_by")).toContain("(requested_by)");
    expect(await indexDef("idx_notification_events_actor_user_id")).toContain("(actor_user_id)");
  });

  it("execs twice without error and keeps the same schema", async () => {
    await getDb()!.exec(migrationSql());
    await getDb()!.exec(migrationSql());
    for (const table of RECORD_TABLES) {
      expect(await columns(table), table).toContain("request_id");
    }
    for (const name of [...REQUEST_ID_INDEXES, ...LOOKUP_INDEXES]) {
      expect(await indexDef(name), name).not.toBe("");
    }
  });
});
