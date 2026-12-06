import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { runWithTenant } from "@/db/tenant";

/**
 * These tests bypass the routes on purpose: they call the database directly with
 * no household filter, so the only thing that can keep two households apart is
 * row-level security. If the policies or the role switch disappear, they fail.
 */

async function seedHousehold(id: string, taskName: string) {
  const db = getDb();
  await db.prepare(`insert into households (id, name, slug) values (?, ?, ?)`).run(id, id, id);
  await db
    .prepare(`insert into users (id, email, name) values (?, ?, ?)`)
    .run(`u-${id}`, `${id}@rls.test`, id);
  await db
    .prepare(
      `insert into memberships (id, household_id, user_id, role, points_total) values (?, ?, ?, 'parent', 0)`,
    )
    .run(`m-${id}`, id, `u-${id}`);
  await db
    .prepare(
      `insert into tasks (id, household_id, name, points, archtype, is_active, verify_required) values (?, ?, ?, 5, 'job', 1, 0)`,
    )
    .run(`t-${id}`, id, taskName);
  await db
    .prepare(
      `insert into lists (id, slate_id, household_id, name, start_date, period, status) values (?, ?, ?, 'L', now(), 'day', 'active')`,
    )
    .run(`l-${id}`, `s-${id}`, id);
  await db
    .prepare(`insert into jobs (id, list_id, name, points, status) values (?, ?, ?, 5, 'todo')`)
    .run(`j-${id}`, `l-${id}`, taskName);
}

describe("Row-level security", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("has RLS enabled on the tenant tables and a non-bypassing app role", async () => {
    const tables = (await getDb()
      .prepare(
        `select relname from pg_class
          where relrowsecurity
            and relname in ('households','memberships','tasks','lists','jobs','users',
                            'points_ledger','points_ledger_links',
                            'household_points_settings','slate_task_user_adjustments')
          order by relname`,
      )
      .all()) as { relname: string }[];
    expect(tables.map((row) => row.relname)).toEqual([
      "household_points_settings",
      "households",
      "jobs",
      "lists",
      "memberships",
      "points_ledger",
      "points_ledger_links",
      "slate_task_user_adjustments",
      "tasks",
      "users",
    ]);

    const role = (await getDb()
      .prepare(`select rolsuper, rolbypassrls from pg_roles where rolname = 'choretle_app'`)
      .get()) as { rolsuper: boolean; rolbypassrls: boolean };
    expect(role).toMatchObject({ rolsuper: false, rolbypassrls: false });
  });

  it("filters an unfiltered read down to the active household", async () => {
    await seedHousehold("hh-a", "A dishes");
    await seedHousehold("hh-b", "B dishes");

    // The owner sees both rows; this is what a missing WHERE clause would return.
    const asOwner = (await getDb().prepare(`select id from tasks order by id`).all()) as { id: string }[];
    expect(asOwner.map((row) => row.id)).toEqual(["t-hh-a", "t-hh-b"]);

    const tasks = (await runWithTenant("hh-a", () =>
      getDb().prepare(`select id from tasks order by id`).all(),
    )) as { id: string }[];
    expect(tasks.map((row) => row.id)).toEqual(["t-hh-a"]);

    // Child tables follow their parent through the policy's EXISTS clause.
    const jobs = (await runWithTenant("hh-a", () =>
      getDb().prepare(`select id from jobs order by id`).all(),
    )) as { id: string }[];
    expect(jobs.map((row) => row.id)).toEqual(["j-hh-a"]);

    // Identity rows are limited to people who belong to this household.
    const users = (await runWithTenant("hh-a", () =>
      getDb().prepare(`select id from users order by id`).all(),
    )) as { id: string }[];
    expect(users.map((row) => row.id)).toEqual(["u-hh-a"]);
  });

  it("refuses to insert a row belonging to another household", async () => {
    await seedHousehold("hh-a", "A");
    await seedHousehold("hh-b", "B");

    await expect(
      runWithTenant("hh-a", () =>
        getDb()
          .prepare(
            `insert into tasks (id, household_id, name, points, archtype, is_active, verify_required)
             values ('t-evil', 'hh-b', 'evil', 1, 'job', 1, 0)`,
          )
          .run(),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot update or delete another household's row", async () => {
    await seedHousehold("hh-a", "A");
    await seedHousehold("hh-b", "B");

    const updated = await runWithTenant("hh-a", () =>
      getDb().prepare(`update tasks set name = 'pwned' where id = 't-hh-b'`).run(),
    );
    expect(updated.rowCount).toBe(0);

    const deleted = await runWithTenant("hh-a", () =>
      getDb().prepare(`delete from tasks where id = 't-hh-b'`).run(),
    );
    expect(deleted.rowCount).toBe(0);

    const row = (await getDb().prepare(`select name from tasks where id = 't-hh-b'`).get()) as {
      name: string;
    };
    expect(row.name).toBe("B");
  });

  it("isolates points ledger, settings and adjustments by household", async () => {
    await seedHousehold("hh-a", "A");
    await seedHousehold("hh-b", "B");

    const db = getDb();
    for (const hh of ["hh-a", "hh-b"]) {
      await db
        .prepare(
          `insert into points_ledger (id, household_id, user_id, kind, points)
           values (?, ?, ?, 'work', 5)`,
        )
        .run(`pl-${hh}`, hh, `u-${hh}`);
      await db
        .prepare(
          `insert into points_ledger_links (from_id, to_id, relation)
           values (?, ?, 'amnesty')`,
        )
        .run(`pl-${hh}`, `pl-${hh}`);
      await db
        .prepare(`insert into household_points_settings (household_id) values (?)`)
        .run(hh);
      await db
        .prepare(`insert into slates (id, household_id, name) values (?, ?, ?)`)
        .run(`s-${hh}`, hh, hh);
      await db
        .prepare(`insert into slate_tasks (id, slate_id, task_id) values (?, ?, ?)`)
        .run(`st-${hh}`, `s-${hh}`, `t-${hh}`);
      // No FKs on the adjustment table: the policy is its only isolation.
      await db
        .prepare(
          `insert into slate_task_user_adjustments (slate_task_id, user_id, adjustment)
           values (?, ?, 2)`,
        )
        .run(`st-${hh}`, `u-${hh}`);
    }

    const ledger = (await runWithTenant("hh-a", () =>
      getDb().prepare(`select id from points_ledger order by id`).all(),
    )) as { id: string }[];
    expect(ledger.map((row) => row.id)).toEqual(["pl-hh-a"]);

    const settings = (await runWithTenant("hh-a", () =>
      getDb().prepare(`select household_id from household_points_settings order by household_id`).all(),
    )) as { household_id: string }[];
    expect(settings.map((row) => row.household_id)).toEqual(["hh-a"]);

    // No household_id on the row: the policy reaches through slate_tasks -> slates.
    const adjustments = (await runWithTenant("hh-a", () =>
      getDb().prepare(`select slate_task_id from slate_task_user_adjustments order by slate_task_id`).all(),
    )) as { slate_task_id: string }[];
    expect(adjustments.map((row) => row.slate_task_id)).toEqual(["st-hh-a"]);

    // No household_id on the row: the policy reaches through points_ledger.
    const links = (await runWithTenant("hh-a", () =>
      getDb().prepare(`select to_id from points_ledger_links order by to_id`).all(),
    )) as { to_id: string }[];
    expect(links.map((row) => row.to_id)).toEqual(["pl-hh-a"]);

    // And an unscoped owner read still sees both, which is what proves the
    // policy is doing the filtering rather than an empty table.
    const all = (await db.prepare(`select id from points_ledger order by id`).all()) as { id: string }[];
    expect(all.map((row) => row.id)).toEqual(["pl-hh-a", "pl-hh-b"]);

    const allLinks = (await db
      .prepare(`select to_id from points_ledger_links order by to_id`)
      .all()) as { to_id: string }[];
    expect(allLinks.map((row) => row.to_id)).toEqual(["pl-hh-a", "pl-hh-b"]);

    // Both ends must be in the tenant: a link from my coverer to another
    // household's debit is rejected by the with-check clause.
    await expect(
      runWithTenant("hh-a", () =>
        getDb()
          .prepare(
            `insert into points_ledger_links (from_id, to_id, relation)
             values ('pl-hh-a', 'pl-hh-b', 'amnesty')`,
          )
          .run(),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("sees nothing when the scope names a household with no data", async () => {
    await seedHousehold("hh-a", "A");

    const tasks = await runWithTenant("hh-nobody", () =>
      getDb().prepare(`select id from tasks`).all(),
    );
    expect(tasks).toEqual([]);
  });

  it("lets a route's owner-scoped escape read across households on purpose", async () => {
    await seedHousehold("hh-a", "A");
    await seedHousehold("hh-b", "B");

    // What /api/auth/me, the household switcher and linked reports rely on.
    const all = await runWithTenant("hh-a", async () => {
      const { suspendTenant } = await import("@/db/tenant");
      return suspendTenant(() => getDb().prepare(`select id from households order by id`).all());
    });
    expect((all as { id: string }[]).map((row) => row.id)).toEqual(["hh-a", "hh-b"]);
  });
});
