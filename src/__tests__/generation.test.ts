/**
 * P1 of the generation plan: converge, the gap #2 fix, the tasks-PUT diff and
 * one `completeJob()`.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold, addHouseholdMember, clearGeneratedLists } from "./integration/fixtures";
import { autoGenerateJobs, generateForSlateDay } from "@/lib/slateAutoGen";
import { completeJob } from "@/lib/jobCompletion";
import { localDateOf, startOfLocalDay, todayIn } from "@/lib/schedule";

// The fixture household is America/New_York, so its local day key is "today" —
// never the host clock or a UTC slice of `new Date()`.
function today(): string {
  return todayIn("America/New_York");
}

/** `shouldGenerateList` floors a day at the slate's UTC creation day. */
async function pinSlateCreation(slateId: string): Promise<void> {
  await getDb()!
    .prepare(`UPDATE slates SET created_at = ? WHERE id = ?`)
    .run(startOfLocalDay(today(), "UTC").toISOString(), slateId);
}

async function slateWithTasks(
  harness: TestHarness,
  opts: { name?: string; taskNames: string[]; frequency?: string } = { taskNames: [] },
) {
  const slate = await harness.invokeHandler("/api/slates", "POST", {
    name: opts.name ?? "Kitchen",
    frequency: opts.frequency ?? "daily",
  });
  await pinSlateCreation(slate.body.id);
  const taskIds: string[] = [];
  for (const name of opts.taskNames) {
    const task = await harness.invokeHandler("/api/tasks", "POST", { name, points: 2 });
    taskIds.push(task.body.id);
  }
  const put = await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: taskIds },
    { slateId: slate.body.id },
  );
  expect(put.status).toBe(200);

  // P6: that PUT reconciles today's list, and every case here is about what the
  // generator does with a slate that has not generated yet. Start from no list.
  await clearGeneratedLists(slate.body.id);

  return { slateId: slate.body.id as string, taskIds };
}

/**
 * Cast the slate the way the rotation board does — then forget the list that edit
 * just reconciled (P6), so the case can watch generation create it.
 */
async function addCast(harness: TestHarness, slateId: string, userIds: string[]) {
  for (const userId of userIds) {
    const rotation = await harness.invokeHandler("/api/rotations", "POST", { slateId, userId });
    expect([200, 201]).toContain(rotation.status);
  }
  await clearGeneratedLists(slateId);
}

async function generate(harness: TestHarness) {
  const res = await harness.invokeHandler("/api/schedules/generate", "POST", { date: today() });
  expect(res.status).toBe(200);
  return res.body as { jobs: any[]; count: number };
}

describe("generation converge (P1)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("creates and reports jobs for a slate with no rotation (gap #2)", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Trash", "Dishes"] });

    const generated = await generate(harness);
    expect(generated.count).toBe(2);
    expect(generated.jobs).toHaveLength(2);
    for (const job of generated.jobs) expect(job.assignedTo).toBeUndefined();

    // rotate with no rotation rows is the open grab pool: one row, slot 'pool'.
    const slots = await getDb()!
      .prepare(`SELECT generation_slot FROM jobs j JOIN lists l ON l.id = j.list_id WHERE l.slate_id = ?`)
      .all(slateId) as any[];
    expect(slots.map((s) => s.generation_slot)).toEqual(["pool", "pool"]);

    const slateTasks = await getDb()!.prepare(`SELECT id FROM slate_tasks WHERE slate_id = ?`).all(slateId) as any[];
    expect(generated.jobs.map((j) => j.slateTaskId).sort()).toEqual(slateTasks.map((st) => st.id).sort());
    expect(taskIds).toHaveLength(2);
  });

  it("converges: running twice for the same day leaves one list and one job set", async () => {
    const harness = new TestHarness();
    const { userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Trash", "Dishes"] });
    await addCast(harness, slateId, [userId]);

    expect((await generate(harness)).count).toBe(2);
    expect((await generate(harness)).count).toBe(0);

    const lists = await getDb()!.prepare(`SELECT count(*)::int AS n FROM lists WHERE slate_id = ?`).get(slateId) as any;
    const jobs = await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM jobs j JOIN lists l ON l.id = j.list_id WHERE l.slate_id = ?`)
      .get(slateId) as any;
    expect(lists.n).toBe(1);
    expect(jobs.n).toBe(2);
  });

  it("does not resurrect a job a leader deleted (ticks create, they do not top up)", async () => {
    const harness = new TestHarness();
    const { userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Trash"] });
    await addCast(harness, slateId, [userId]);

    const first = await generate(harness);
    expect(first.count).toBe(1);

    const removed = await harness.invokeHandler("/api/jobs", "DELETE", { id: first.jobs[0].id });
    expect(removed.status).toBe(200);

    expect((await generate(harness)).count).toBe(0);
    const remaining = await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM jobs j JOIN lists l ON l.id = j.list_id WHERE l.slate_id = ?`)
      .get(slateId) as any;
    expect(remaining.n).toBe(0);
  });

  it("fans out one copy per cast member in 'all' mode and never duplicates after a reassignment", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const second = await addHouseholdMember(householdId, "child", "Second");
    const third = await addHouseholdMember(householdId, "child", "Third");
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Own room", "Laundry"] });

    for (const id of [userId, second, third]) {
      const rotation = await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: id });
      expect(rotation.status).toBe(201);
    }
    await clearGeneratedLists(slateId);
    await getDb()!.prepare(`UPDATE slates SET assignment_mode = 'all' WHERE id = ?`).run(slateId);

    const generated = await generate(harness);
    // 3 people x 2 tasks, one job per (task, person).
    expect(generated.count).toBe(6);
    const rows = await getDb()!
      .prepare(`SELECT slate_task_id, assigned_to, generation_slot FROM jobs j JOIN lists l ON l.id = j.list_id WHERE l.slate_id = ?`)
      .all(slateId) as any[];
    expect(new Set(rows.map((r) => `${r.slate_task_id}:${r.assigned_to}`)).size).toBe(6);
    expect(rows.every((r) => r.generation_slot === r.assigned_to)).toBe(true);

    expect((await generate(harness)).count).toBe(0);

    // A leader reassigns one copy. assigned_to is mutable; the slot is not, so
    // the next converge run still finds the key occupied.
    const moved = await harness.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "doing", assignedTo: second },
      { jobId: generated.jobs[0].id },
    );
    expect(moved.status).toBe(200);
    expect((await generate(harness)).count).toBe(0);

    const after = await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM jobs j JOIN lists l ON l.id = j.list_id WHERE l.slate_id = ?`)
      .get(slateId) as any;
    expect(after.n).toBe(6);
  });

  it("pool mode: a claimed job is not duplicated by the next run", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const childId = await addHouseholdMember(householdId, "child", "Claimer");
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Dishes"] });
    await getDb()!.prepare(`UPDATE slates SET assignment_mode = 'pool' WHERE id = ?`).run(slateId);

    const generated = await generate(harness);
    expect(generated.count).toBe(1);
    expect(generated.jobs[0].assignedTo).toBeUndefined();

    const child = new TestHarness();
    const childRow = await getDb()!.prepare(`SELECT email FROM users WHERE id = ?`).get(childId) as any;
    await child.invokeHandler("/api/auth/signin", "POST", { email: childRow.email, password: "test" });
    const claimed = await child.invokeHandler("/api/jobs/[jobId]", "PUT", { claim: true }, { jobId: generated.jobs[0].id });
    expect(claimed.status).toBe(200);
    expect(claimed.body.job.assignedTo).toBe(childId);

    expect((await generate(harness)).count).toBe(0);
  });

  it("a slate whose tasks are all filtered out for the day leaves no empty list", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Never today"] });

    // A task schedule that never matches: a list with zero jobs is not a list.
    await getDb()!
      .prepare(`UPDATE tasks SET schedule = ? WHERE id = ?`)
      .run(JSON.stringify({ type: "daysOfWeek", daysOfWeek: [] }), taskIds[0]);

    const generated = await generate(harness);
    expect(generated.count).toBe(0);
    const lists = await getDb()!.prepare(`SELECT count(*)::int AS n FROM lists WHERE slate_id = ?`).get(slateId) as any;
    expect(lists.n).toBe(0);
  });

  it("the jobs insert arbitrates on the partial converge index", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Trash"] });

    const first = await generateForSlateDay(slateId, householdId, today());
    expect(first.created).toHaveLength(1);
    const row = first.created[0];

    // A second insert for the same (list, slate_task, slot) must be a no-op
    // rather than an error or a duplicate — this is what makes reconcile safe
    // to run twice.
    const again = await getDb()!
      .prepare(
        `INSERT INTO jobs (id, list_id, slate_task_id, assigned_to, name, points, status, generation_slot)
         VALUES (?, ?, ?, NULL, 'Dup', 0, 'todo', 'pool')
         ON CONFLICT (list_id, slate_task_id, generation_slot) WHERE slate_task_id IS NOT NULL DO NOTHING
         RETURNING id`,
      )
      .all(`job-dup-${crypto.randomUUID()}`, row.listId, row.slateTaskId) as any[];
    expect(again).toHaveLength(0);

    const jobs = await getDb()!.prepare(`SELECT count(*)::int AS n FROM jobs WHERE list_id = ?`).get(row.listId) as any;
    expect(jobs.n).toBe(1);
  });

  it("concurrent converges for the same day produce one job set", async () => {    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Trash", "Dishes"] });

    const results = await Promise.allSettled([
      generateForSlateDay(slateId, householdId, today()),
      generateForSlateDay(slateId, householdId, today()),
    ]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);

    const jobs = await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM jobs j JOIN lists l ON l.id = j.list_id WHERE l.slate_id = ?`)
      .get(slateId) as any;
    const lists = await getDb()!.prepare(`SELECT count(*)::int AS n FROM lists WHERE slate_id = ?`).get(slateId) as any;
    expect(lists.n).toBe(1);
    expect(jobs.n).toBe(2);
  });
});

describe("tasks PUT is a diff (P1)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("removes a dropped task, keeps the surviving row and is idempotent", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Trash", "Dishes", "Bins"] });

    const first = await getDb()!.prepare(`SELECT id, task_id FROM slate_tasks WHERE slate_id = ? ORDER BY "order"`).all(slateId) as any[];
    expect(first.map((r) => r.task_id)).toEqual(taskIds);

    // Drop the middle task.
    const dropped = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [taskIds[0], taskIds[2]] },
      { slateId },
    );
    expect(dropped.status).toBe(200);

    const afterDrop = await getDb()!.prepare(`SELECT id, task_id FROM slate_tasks WHERE slate_id = ? ORDER BY "order"`).all(slateId) as any[];
    expect(afterDrop.map((r) => r.task_id)).toEqual([taskIds[0], taskIds[2]]);
    // The surviving rows are the same rows, not new ones.
    expect(afterDrop[0].id).toBe(first[0].id);
    expect(afterDrop[1].id).toBe(first[2].id);

    // No-op save: same rows, same ids, same order.
    const again = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [taskIds[0], taskIds[2]] },
      { slateId },
    );
    expect(again.status).toBe(200);
    const afterNoop = await getDb()!.prepare(`SELECT id, task_id, "order" FROM slate_tasks WHERE slate_id = ? ORDER BY "order"`).all(slateId) as any[];
    expect(afterNoop).toEqual(afterDrop.map((r, i) => ({ id: r.id, task_id: r.task_id, order: i })));
  });

  it("keeps points_override on a reorder", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Trash", "Dishes"] });
    await getDb()!.prepare(`UPDATE slate_tasks SET points_override = 9 WHERE slate_id = ? AND task_id = ?`).run(slateId, taskIds[0]);

    await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [taskIds[1], taskIds[0]] },
      { slateId },
    );

    const row = await getDb()!
      .prepare(`SELECT points_override FROM slate_tasks WHERE slate_id = ? AND task_id = ?`)
      .get(slateId, taskIds[0]) as any;
    expect(row.points_override).toBe(9);
  });
});

describe("completeJob is the only place a job pays out (P1)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("awards points exactly once, even when called twice", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Wash car"] });
    await getDb()!.prepare(`UPDATE tasks SET points = 5`).run();
    await addCast(harness, slateId, [userId]);

    const generated = await generate(harness);
    const jobId = generated.jobs[0].id;

    const first = await completeJob(jobId, userId);
    expect(first.firstCompletion).toBe(true);
    expect(first.pointsAwarded).toBe(5);
    expect(first.job?.status).toBe("done");
    expect(first.job?.completed_at).toBeTruthy();

    const second = await completeJob(jobId, userId);
    expect(second.firstCompletion).toBe(false);
    expect(second.pointsAwarded).toBe(0);

    const points = await getDb()!.prepare(`SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`).get(userId, householdId) as any;
    expect(points.points_total).toBe(5);

    const ledger = await getDb()!
      .prepare(`SELECT * FROM points_ledger WHERE job_id = ? AND kind = 'work'`)
      .all(jobId) as any[];
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ user_id: userId, points: 5, cycle: 0, source: "completion" });
    const ledgerSum = await getDb()!
      .prepare(`SELECT coalesce(sum(points), 0)::int AS n FROM points_ledger WHERE user_id = ? AND household_id = ?`)
      .get(userId, householdId) as any;
    expect(ledgerSum.n).toBe(points.points_total);

    const history = await getDb()!.prepare(`SELECT action FROM job_history WHERE job_id = ?`).all(jobId) as any[];
    expect(history).toHaveLength(1);
    expect(history[0].action).toBe("status_todo_to_done");
  });

  it("records a system auto-approval with its reason", async () => {
    const harness = new TestHarness();
    const { userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Wash car"] });
    await addCast(harness, slateId, [userId]);
    const jobId = (await generate(harness)).jobs[0].id;

    await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });

    const auto = await completeJob(jobId, { auto: true, reason: "Auto-approved: next interval" });
    expect(auto.firstCompletion).toBe(true);
    expect(auto.job?.status).toBe("done");

    const history = await getDb()!.prepare(`SELECT action, details FROM job_history WHERE job_id = ? ORDER BY created_at`).all(jobId) as any[];
    expect(history.at(-1)).toMatchObject({ action: "auto_approved", details: "Auto-approved: next interval" });
  });

  it("completing through the job route pays once and refuses a second close", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Wash car"] });
    await getDb()!.prepare(`UPDATE tasks SET points = 4`).run();
    await addCast(harness, slateId, [userId]);
    const jobId = (await generate(harness)).jobs[0].id;

    const done = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(done.status).toBe(200);
    expect(done.body.job.status).toBe("done");

    const twice = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(twice.status).toBe(400);

    const points = await getDb()!.prepare(`SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`).get(userId, householdId) as any;
    expect(points.points_total).toBe(4);
  });

  it("pays the person the chore is handed to in the same request that closes it", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const helperId = await addHouseholdMember(householdId, "child", "Helper");
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Wash car"] });
    await getDb()!.prepare(`UPDATE tasks SET points = 3`).run();
    await addCast(harness, slateId, [userId]);
    const jobId = (await generate(harness)).jobs[0].id;

    const done = await harness.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "done", assignedTo: helperId },
      { jobId },
    );
    expect(done.status).toBe(200);

    const owner = await getDb()!.prepare(`SELECT points_total FROM memberships WHERE user_id = ?`).get(helperId) as any;
    const former = await getDb()!.prepare(`SELECT points_total FROM memberships WHERE user_id = ?`).get(userId) as any;
    expect(owner.points_total).toBe(3);
    expect(former.points_total).toBe(0);
  });
});

describe("generation runs on the household's local day (P2)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("uses the household timezone for 'today' and stamps the day key the index folds", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTasks(harness, { taskNames: ["Dishes"] });

    // UTC+14: its local day is what generation must target, not the server's.
    await getDb()!.prepare(`UPDATE households SET timezone = ? WHERE id = ?`).run("Pacific/Kiritimati", householdId);
    const localDate = todayIn("Pacific/Kiritimati");

    const jobs = await autoGenerateJobs(householdId);
    expect(jobs).toHaveLength(1);

    const list = await getDb()!
      .prepare(`SELECT start_date FROM lists WHERE slate_id = ?`)
      .get(slateId) as any;
    // Stored as the day's UTC midnight, so idx_lists_slate_start folds to the
    // same key the generator planned for.
    expect(localDateOf(new Date(list.start_date), "UTC")).toBe(localDate);

    // Same day, second run: the list is the ledger, nothing is created.
    expect(await autoGenerateJobs(householdId)).toHaveLength(0);
  });
});

describe("points pricing snapshots", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("snapshots base, adjustment and boost, and pays the boosted total", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Mop"] });
    await getDb()!.prepare(`UPDATE tasks SET points = 10 WHERE id = ?`).run(taskIds[0]);

    const st = (await getDb()!
      .prepare(`SELECT id FROM slate_tasks WHERE slate_id = ? AND task_id = ?`)
      .get(slateId, taskIds[0])) as any;
    await getDb()!
      .prepare(`INSERT INTO slate_task_user_adjustments (slate_task_id, user_id, adjustment) VALUES (?, ?, 5)`)
      .run(st.id, userId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(userId, householdId);

    await addCast(harness, slateId, [userId]);
    const generated = await generate(harness);

    expect(generated.jobs).toHaveLength(1);
    expect(generated.jobs[0].points).toBe(18);
    const job = await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(generated.jobs[0].id) as any;
    expect(job).toMatchObject({
      points_base: 10,
      points_adjustment: 5,
      points_bonus_pct: 20,
      points: 18,
      assigned_by: null,
    });
  });

  it("gives a pool job no adjustment or boost", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Bins"] });
    await getDb()!.prepare(`UPDATE tasks SET points = 10 WHERE id = ?`).run(taskIds[0]);

    const generated = await generate(harness);
    const job = await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(generated.jobs[0].id) as any;
    expect(job).toMatchObject({
      assigned_to: null,
      points_base: 10,
      points_adjustment: 0,
      points_bonus_pct: 0,
      points: 10,
    });
  });

  it("stores zero bonus when boost is disabled", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Dust"] });
    await getDb()!.prepare(`UPDATE tasks SET points = 10 WHERE id = ?`).run(taskIds[0]);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(userId, householdId);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET boost_enabled = false WHERE household_id = ?`)
      .run(householdId);

    await addCast(harness, slateId, [userId]);
    const generated = await generate(harness);
    const job = await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(generated.jobs[0].id) as any;
    expect(job).toMatchObject({
      points_base: 10,
      points_adjustment: 0,
      points_bonus_pct: 0,
      points: 10,
    });
  });

  it("keeps an explicit zero override distinct from an inherited base", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Zero", "Inherit"] });
    for (const taskId of taskIds) {
      await getDb()!.prepare(`UPDATE tasks SET points = 10 WHERE id = ?`).run(taskId);
    }
    await getDb()!
      .prepare(`UPDATE slate_tasks SET points_override = 0 WHERE slate_id = ? AND task_id = ?`)
      .run(slateId, taskIds[0]);
    await getDb()!
      .prepare(`UPDATE slate_tasks SET points_override = NULL WHERE slate_id = ? AND task_id = ?`)
      .run(slateId, taskIds[1]);

    const generated = await generate(harness);
    const jobs = (await getDb()!
      .prepare(`SELECT j.*, st.task_id FROM jobs j JOIN slate_tasks st ON st.id = j.slate_task_id
                 WHERE j.id = ANY(?)`)
      .all(generated.jobs.map((job) => job.id))) as any[];
    const byTask = new Map(jobs.map((job) => [job.task_id, job]));
    expect(byTask.get(taskIds[0])).toMatchObject({ points_base: 0, points: 0 });
    expect(byTask.get(taskIds[1])).toMatchObject({ points_base: 10, points: 10 });
  });
});

describe("ledger pays the priced total", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("a generated job's completion pays the final points, not the base", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Mop"] });
    await getDb()!.prepare(`UPDATE tasks SET points = 10 WHERE id = ?`).run(taskIds[0]);
    const st = (await getDb()!
      .prepare(`SELECT id FROM slate_tasks WHERE slate_id = ? AND task_id = ?`)
      .get(slateId, taskIds[0])) as any;
    await getDb()!
      .prepare(`INSERT INTO slate_task_user_adjustments (slate_task_id, user_id, adjustment) VALUES (?, ?, 5)`)
      .run(st.id, userId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(userId, householdId);

    await addCast(harness, slateId, [userId]);
    const generated = await generate(harness);
    const jobId = generated.jobs[0].id;

    const result = await completeJob(jobId, userId);
    expect(result.pointsAwarded).toBe(18);

    const total = (await getDb()!
      .prepare(`SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`)
      .get(userId, householdId)) as any;
    expect(total.points_total).toBe(18);
    const ledger = (await getDb()!
      .prepare(`SELECT points FROM points_ledger WHERE job_id = ? AND kind = 'work'`)
      .all(jobId)) as any[];
    expect(ledger).toHaveLength(1);
    expect(ledger[0].points).toBe(18);
  });
});
