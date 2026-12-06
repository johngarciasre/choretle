/**
 * P1: the default household timezone is `America/Los_Angeles`.
 *
 * The column default and the code defaults changed, but existing rows are
 * deliberately left alone — the human owns the seed data. Migration 011 is
 * re-runnable and must never rewrite a household whose zone is already set.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "@/__tests__/integration/harness";

const MIGRATION_011 = path.join(process.cwd(), "db", "migrations", "011_seasons_awards_p1.sql");

async function timezoneDefault(): Promise<string | null> {
  const row = (await getDb()!
    .prepare(
      `SELECT column_default FROM information_schema.columns
        WHERE table_name = 'households' AND column_name = 'timezone'`,
    )
    .get()) as any;
  return row?.column_default ?? null;
}

async function timezoneOf(householdId: string): Promise<string | null> {
  const row = (await getDb()!
    .prepare(`SELECT timezone FROM households WHERE id = ?`)
    .get(householdId)) as any;
  return row?.timezone ?? null;
}

describe("household timezone default (migration 011)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("keeps America/Los_Angeles as the column default after the migrations", async () => {
    expect(await timezoneDefault()).toContain("America/Los_Angeles");
  });

  it("gives an insert that omits timezone the Los Angeles default", async () => {
    await getDb()!
      .prepare(`INSERT INTO households (id, name, slug) VALUES (?, ?, ?)`)
      .run("hh-default", "Default", "default");

    expect(await timezoneOf("hh-default")).toBe("America/Los_Angeles");
  });

  it("re-executing 011 changes the default but leaves an explicit zone alone", async () => {
    await getDb()!
      .prepare(`INSERT INTO households (id, name, slug, timezone) VALUES (?, ?, ?, ?)`)
      .run("hh-ny", "New York", "new-york", "America/New_York");

    await getDb()!.exec(fs.readFileSync(MIGRATION_011, "utf8"));
    await getDb()!.exec(fs.readFileSync(MIGRATION_011, "utf8"));

    expect(await timezoneDefault()).toContain("America/Los_Angeles");
    expect(await timezoneOf("hh-ny")).toBe("America/New_York");
  });

  it("a fresh signup household defaults to Los Angeles", async () => {
    // The signup route inserts no `timezone`, so this exercises the column
    // default through the real route rather than a hand-written insert.
    const harness = new TestHarness();
    const signup = await harness.signUp("fresh-la@choretle.dev");
    expect(signup.status).toBe(200);
    const householdId = signup.body.householdId as string;
    expect(householdId).toBeTruthy();

    expect(await timezoneOf(householdId)).toBe("America/Los_Angeles");
  });
});
