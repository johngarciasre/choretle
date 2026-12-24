/**
 * P0 of the generation plan (db/migrations/003_generation.sql).
 *
 * These are schema-level assertions: the columns, indexes and constraints every
 * later phase writes through have to exist, and slate_tasks identity has to
 * survive a reorder before converge can key on it.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold, createListFixture } from "./integration/fixtures";

async function columns(table: string): Promise<string[]> {
  const rows = await getDb()!
    .prepare(`SELECT column_name FROM information_schema.columns WHERE table_name = ?`)
    .all(table) as any[];
  return rows.map((r) => r.column_name);
}

describe("generation schema (migration 003)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("adds the converge key and its partial unique index", async () => {
    expect(await columns("jobs")).toContain("generation_slot");

    const index = await getDb()!
      .prepare(`SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_jobs_list_slate_task_slot'`)
      .get() as any;
    expect(index?.indexdef).toContain("UNIQUE");
    expect(index?.indexdef).toContain("generation_slot");
    expect(index?.indexdef).toContain("slate_task_id IS NOT NULL");
  });

  it("gives jobs one slot per (list, slate task) and allows pool and one-off rows", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    const now = new Date().toISOString();

    const insert = (id: string, slateTaskId: string | null, slot: string | null) =>
      getDb()!
        .prepare(
          `INSERT INTO jobs (id, list_id, slate_task_id, name, points, status, generation_slot, created_at, updated_at)
           VALUES (?, ?, ?, 'J', 1, 'todo', ?, ?, ?)`,
        )
        .run(id, listId, slateTaskId, slot, now, now);

    await insert("job-a", "stask-s-1", "user-1");

    // Same task, same person, same list: refused.
    await expect(insert("job-b", "stask-s-1", "user-1")).rejects.toThrow();

    // Same task, different slot (a fan-out copy): allowed.
    await insert("job-c", "stask-s-1", "user-2");
    // Pool jobs carry the literal slot.
    await insert("job-d", "stask-s-1", "pool");
    // One-off chores have no slate task, so the partial index ignores them.
    await insert("job-e", null, null);
    await insert("job-f", null, null);
  });

  it("adds assignment_mode and restricted_board_scope with their defaults and checks", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);

    const slate = await getDb()!.prepare(`SELECT assignment_mode FROM slates WHERE household_id = ?`).get(householdId) as any;
    expect(slate).toBeUndefined(); // no slates yet

    const created = await harness.invokeHandler("/api/slates", "POST", { name: "Kitchen" });
    const row = await getDb()!.prepare(`SELECT assignment_mode FROM slates WHERE id = ?`).get(created.body.id) as any;
    expect(row.assignment_mode).toBe("rotate");

    await expect(
      getDb()!.prepare(`UPDATE slates SET assignment_mode = 'nope' WHERE id = ?`).run(created.body.id),
    ).rejects.toThrow();

    const household = await getDb()!.prepare(`SELECT restricted_board_scope FROM households WHERE id = ?`).get(householdId) as any;
    expect(household.restricted_board_scope).toBe("own");
    await expect(
      getDb()!.prepare(`UPDATE households SET restricted_board_scope = 'nope' WHERE id = ?`).run(householdId),
    ).rejects.toThrow();
  });

  it("renames rotations.interval_days to holds_for and defaults it to one occurrence", async () => {
    expect(await columns("rotations")).toContain("holds_for");
    expect(await columns("rotations")).not.toContain("interval_days");

    const harness = new TestHarness();
    const { userId } = await signInAndGetHousehold(harness);
    const slate = await harness.invokeHandler("/api/slates", "POST", { name: "Kitchen" });
    const rotation = await harness.invokeHandler("/api/rotations", "POST", { slateId: slate.body.id, userId });

    expect(rotation.status).toBe(201);
    expect(rotation.body.holds_for).toBe(1);
  });

  it("keeps slate_tasks identity across a reorder", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const slate = await harness.invokeHandler("/api/slates", "POST", { name: "Kitchen" });
    const trash = await harness.invokeHandler("/api/tasks", "POST", { name: "Trash", points: 2 });
    const dishes = await harness.invokeHandler("/api/tasks", "POST", { name: "Dishes", points: 3 });

    const first = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [trash.body.id, dishes.body.id] },
      { slateId: slate.body.id },
    );
    expect(first.status).toBe(200);

    // A job that already points at the trash row.
    const job = await harness.invokeHandler("/api/jobs", "POST", {
      listId: await createListFixture(householdId),
      slateTaskId: `stask-${slate.body.id}-${trash.body.id}`,
      name: "Trash",
      points: 2,
    });
    expect(job.status).toBe(200);

    // Reorder through the PUT.
    const reordered = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [dishes.body.id, trash.body.id] },
      { slateId: slate.body.id },
    );
    expect(reordered.status).toBe(200);

    const stillTrash = await getDb()!.prepare(
      `SELECT t.name FROM jobs j JOIN slate_tasks st ON st.id = j.slate_task_id JOIN tasks t ON t.id = st.task_id WHERE j.id = ?`,
    ).get(job.body.id) as any;
    expect(stillTrash.name).toBe("Trash");

    const rows = await getDb()!.prepare(`SELECT id, task_id, "order" FROM slate_tasks WHERE slate_id = ? ORDER BY "order"`).all(slate.body.id) as any[];
    expect(rows.map((r) => r.task_id)).toEqual([dishes.body.id, trash.body.id]);
    expect(rows.map((r) => r.id)).toEqual([
      `stask-${slate.body.id}-${dishes.body.id}`,
      `stask-${slate.body.id}-${trash.body.id}`,
    ]);
  });

  it("accepts closed and archived lists and rejects an unknown status", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);

    await getDb()!.prepare(`UPDATE lists SET status = 'closed' WHERE id = ?`).run(listId);
    await getDb()!.prepare(`UPDATE lists SET status = 'archived' WHERE id = ?`).run(listId);
    await expect(
      getDb()!.prepare(`UPDATE lists SET status = 'finished' WHERE id = ?`).run(listId),
    ).rejects.toThrow();
  });

  it("creates the scheduler run and work unit tables", async () => {
    const now = new Date().toISOString();
    await getDb()!
      .prepare(`INSERT INTO scheduler_runs (id, started_at) VALUES (?, ?)`)
      .run("run-1", now);

    const insertUnit = (id: string, status: string) =>
      getDb()!
        .prepare(
          `INSERT INTO run_units (id, household_id, local_date, due_at, status) VALUES (?, 'hh-1', '2026-11-30', ?, ?)`,
        )
        .run(id, now, status);

    await insertUnit("unit-1", "pending");
    // One unit per household per local day — the unique key is the lock.
    await expect(insertUnit("unit-2", "pending")).rejects.toThrow();
    await expect(insertUnit("unit-3", "bogus")).rejects.toThrow();
  });
});
