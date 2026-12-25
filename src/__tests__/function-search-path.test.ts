/**
 * Migration 015: pin search_path on public.record_assignment_event() to clear
 * Supabase security advisor 0011 while preserving trigger writes.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";

describe("record_assignment_event search_path (migration 015)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("pins search_path to public, pg_temp and still records assignment events", async () => {
    const db = getDb();
    const proc = (await db
      .prepare(
        `select p.proconfig
           from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'
            and p.proname = 'record_assignment_event'`,
      )
      .get()) as { proconfig: string[] | null } | undefined;

    expect(proc?.proconfig).toContain("search_path=public, pg_temp");

    await db
      .prepare(`insert into households (id, name, slug) values ('hh-sp', 'SP', 'hh-sp')`)
      .run();
    await db
      .prepare(`insert into users (id, email, name) values ('u-sp-a', 'a@sp.test', 'A'), ('u-sp-b', 'b@sp.test', 'B')`)
      .run();
    await db
      .prepare(`insert into slates (id, household_id, name) values ('s-sp', 'hh-sp', 'Slate')`)
      .run();
    await db
      .prepare(`insert into lists (id, household_id, slate_id, name, start_date) values ('l-sp', 'hh-sp', 's-sp', 'Today', '2026-12-24T00:00:00Z')`)
      .run();
    await db
      .prepare(
        `insert into jobs (id, list_id, name, status, assigned_to, assigned_by)
         values ('j-sp', 'l-sp', 'Dishes', 'todo', 'u-sp-b', 'u-sp-a')`,
      )
      .run();

    const events = (await db
      .prepare(`select household_id, job_id, assigned_to, assigned_by from assignment_events where job_id = 'j-sp'`)
      .all()) as Array<{ household_id: string; job_id: string; assigned_to: string; assigned_by: string }>;

    expect(events).toEqual([
      {
        household_id: "hh-sp",
        job_id: "j-sp",
        assigned_to: "u-sp-b",
        assigned_by: "u-sp-a",
      },
    ]);
  });
});
