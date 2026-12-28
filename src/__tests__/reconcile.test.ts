/**
 * P6 of the generation plan: reconcile on slate edit (§8, D7).
 *
 * These cases drive the real route handlers, because the point of the phase is
 * that the change is visible **in the same request** that caused it — a direct
 * call to `reconcileSlateToday` would prove the function works and not that any
 * edit actually reaches it.
 *
 * Households are pinned to UTC so "today" is the day key the fixtures can compute,
 * and every slate is `daily` so `shouldGenerateList` cannot depend on where in the
 * week the suite happens to run.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold, addHouseholdMember } from "./integration/fixtures";
import { reconcileSlateToday, REMOVED_FROM_SLATE } from "@/lib/reconcile";
import { todayIn } from "@/lib/schedule";
import { applyReview } from "@/lib/review";

// ─── Fixtures ───────────────────────────────────────────────────────

async function useUtcHousehold(householdId: string) {
  await getDb()!
    .prepare(`UPDATE households SET timezone = 'UTC' WHERE id = ?`)
    .run(householdId);
}

/** Yesterday as a day key, so a weekly slate is not due today whatever the hour. */
function yesterday(): string {
  const today = todayIn("UTC");
  return new Date(Date.parse(`${today}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);
}

async function slateWithTasks(
  harness: TestHarness,
  opts: { name?: string; taskNames: string[]; frequency?: string; interval?: number },
) {
  const slate = await harness.invokeHandler("/api/slates", "POST", {
    name: opts.name ?? "Kitchen",
    frequency: opts.frequency ?? "daily",
    interval: opts.interval ?? 1,
  });
  expect(slate.status).toBe(201);

  const taskIds: string[] = [];
  for (const name of opts.taskNames) {
    const task = await harness.invokeHandler("/api/tasks", "POST", { name, points: 2 });
    expect(task.status).toBe(200);
    taskIds.push(task.body.id);
  }
  return { slateId: slate.body.id as string, taskIds };
}

/** Save an explicit task set. This is also the edit that reconciles (§8). */
async function saveTasks(harness: TestHarness, slateId: string, taskIds: string[]) {
  const res = await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: taskIds },
    { slateId },
  );
  expect(res.status).toBe(200);
  return res.body as { success: boolean; reconcile: any; conflicts: any[] };
}

/** The jobs on the slate's list for today, oldest first. */
async function todayJobs(slateId: string): Promise<any[]> {
  return (await getDb()!
    .prepare(
      `SELECT j.* FROM jobs j JOIN lists l ON l.id = j.list_id
        WHERE l.slate_id = ? ORDER BY j.created_at, j.name`,
    )
    .all(slateId)) as any[];
}

async function listCount(slateId: string): Promise<number> {
  const row = (await getDb()!
    .prepare(`SELECT count(*)::int AS n FROM lists WHERE slate_id = ?`)
    .get(slateId)) as any;
  return row.n;
}

async function jobRow(jobId: string): Promise<any> {
  return await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
}

async function historyFor(jobId: string): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT action, details FROM job_history WHERE job_id = ? ORDER BY created_at`)
    .all(jobId)) as any[];
}

async function pointsOf(userId: string): Promise<number> {
  const row = (await getDb()!
    .prepare(`SELECT points_total FROM memberships WHERE user_id = ?`)
    .get(userId)) as any;
  return row?.points_total ?? 0;
}

// ─── The five behaviours of §8 ──────────────────────────────────────

describe("reconcile on slate edit (§8)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("a rotation change reassigns today's untouched job inside the same request", async () => {
    const harness = new TestHarness();
    const { householdId, userId: alice } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const bob = await addHouseholdMember(householdId, "child", "Bob");
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Dishes"] });

    // Saving a task set on a slate that is due today creates today's list (§8
    // step 1) with one open-pool job — an edit is visible immediately.
    const saved = await saveTasks(harness, slateId, taskIds);
    expect(saved.reconcile).toEqual({ added: 1, updated: 0, removed: 0, lost: 0 });
    expect(await listCount(slateId)).toBe(1);
    let jobs = await todayJobs(slateId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].assigned_to).toBeNull();

    // Adding a rotation is itself an edit: the untouched pool row takes the owner.
    const assigned = await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: alice });
    expect(assigned.status).toBe(201);
    expect(assigned.body.reconcile).toEqual({ added: 0, updated: 1, removed: 0, lost: 0 });

    jobs = await todayJobs(slateId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].assigned_to).toBe(alice);

    // Hand the turn to Bob. One request, and today's job has moved: no second copy,
    // no waiting for tomorrow.
    const moved = await harness.invokeHandler("/api/rotations", "PUT", {
      id: assigned.body.id,
      slateId,
      userId: bob,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.reconcile).toEqual({ added: 0, updated: 1, removed: 0, lost: 0 });

    jobs = await todayJobs(slateId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].assigned_to).toBe(bob);
    // The generator stamp moves with the owner, or the next converge would see
    // the old slot free and add a duplicate of the same chore.
    expect(jobs[0].generation_slot).toBe(bob);

    expect((await harness.invokeHandler("/api/rotations?householdId=x", "GET")).status).toBe(200);
  });

  it("removing a tasked, untouched job deletes it and its list_task", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, {
      taskNames: ["Trash", "Dishes"],
    });
    await saveTasks(harness, slateId, taskIds);

    const before = await todayJobs(slateId);
    expect(before).toHaveLength(2);
    const trash = before.find((job) => job.name === "Trash");
    const dishes = before.find((job) => job.name === "Dishes");
    const listId = trash.list_id;

    // Nobody touched Trash: dropping it from the slate drops the chore.
    const saved = await saveTasks(harness, slateId, [taskIds[1]]);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 1, lost: 0 });

    const after = await todayJobs(slateId);
    expect(after.map((job) => job.id)).toEqual([dishes.id]);
    expect(await jobRow(trash.id)).toBeUndefined();
    expect(await historyFor(trash.id)).toEqual([]);

    // One list_tasks row per slate task, and the removed task's row went with it.
    const listTasks = (await getDb()!
      .prepare(`SELECT slate_task_id FROM list_tasks WHERE list_id = ?`)
      .all(listId)) as any[];
    expect(listTasks.map((row) => row.slate_task_id)).toEqual([dishes.slate_task_id]);
    expect(await listCount(slateId)).toBe(1);
  });

  it("removing a tasked job already in progress marks it lost, not deleted", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, {
      taskNames: ["Trash", "Dishes"],
    });
    await saveTasks(harness, slateId, taskIds);

    const trash = (await todayJobs(slateId)).find((job) => job.name === "Trash");
    // Give it an owner with a nonzero balance, so a reset-to-zero is caught too.
    const assignee = await addHouseholdMember(householdId, "child", "Owner");
    await getDb()!.prepare(`UPDATE jobs SET assigned_to = ? WHERE id = ?`).run(assignee, trash.id);
    await getDb()!.prepare(`UPDATE memberships SET points_total = 11 WHERE user_id = ?`).run(assignee);
    expect(await pointsOf(assignee)).toBe(11);
    const started = await harness.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "doing" },
      { jobId: trash.id },
    );
    expect(started.status).toBe(200);

    const saved = await saveTasks(harness, slateId, [taskIds[1]]);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 1 });

    const row = await jobRow(trash.id);
    expect(row.status).toBe("lost");
    // The token is what the digest and "where did my chore go" group on.
    expect((await historyFor(trash.id)).at(-1)).toMatchObject({
      action: "lost",
      details: REMOVED_FROM_SLATE,
    });
    // `removed_from_slate` is administrative: no penalty, no fee, no movement.
    // 11 is seeded so a reset-to-zero would fail this assertion.
    expect(await pointsOf(assignee)).toBe(11);

    // A later edit that changes the task's points must not re-price lost work.
    await getDb()!.prepare(`UPDATE tasks SET points = 99`).run();
    await saveTasks(harness, slateId, [taskIds[1]]);
    expect((await jobRow(trash.id)).points).toBe(trash.points);
  });

  it("never touches a done job, even when its task leaves the slate", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, {
      taskNames: ["Trash", "Dishes"],
    });
    await saveTasks(harness, slateId, taskIds);

    // Assigned, so completing it pays out through the one payout path.
    const rotation = await harness.invokeHandler("/api/rotations", "POST", { slateId, userId });
    expect(rotation.status).toBe(201);

    const trash = (await todayJobs(slateId)).find((job) => job.name === "Trash");
    const done = await harness.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "done" },
      { jobId: trash.id },
    );
    expect(done.status).toBe(200);

    const saved = await saveTasks(harness, slateId, [taskIds[1]]);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 0 });

    const row = await jobRow(trash.id);
    expect(row.status).toBe("done");
    const originalPoints = row.points;
    const points = (await getDb()!
      .prepare(`SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`)
      .get(userId, householdId)) as any;
    expect(points.points_total).toBe(2);

    // A later edit that changes task points must not re-price done work.
    await getDb()!.prepare(`UPDATE tasks SET points = 99`).run();
    await saveTasks(harness, slateId, [taskIds[1]]);
    expect((await jobRow(trash.id)).points).toBe(originalPoints);
  });

  it("is idempotent: a second reconcile adds, updates and removes nothing", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const child = await addHouseholdMember(householdId, "child", "Helper");
    const { slateId, taskIds } = await slateWithTasks(harness, {
      taskNames: ["Trash", "Dishes"],
    });
    await harness.invokeHandler("/api/rotations", "POST", { slateId, userId });
    await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: child, order: 1 });
    await saveTasks(harness, slateId, taskIds);

    const first = await reconcileSlateToday(slateId, householdId);
    expect(first).toEqual({ added: 0, updated: 0, removed: 0, lost: 0 });

    const once = await todayJobs(slateId);
    const second = await reconcileSlateToday(slateId, householdId);
    expect(second).toEqual({ added: 0, updated: 0, removed: 0, lost: 0 });

    const twice = await todayJobs(slateId);
    expect(twice.map((job) => job.id)).toEqual(once.map((job) => job.id));
    expect(await listCount(slateId)).toBe(1);
  });

  it("a no-op edit adds, updates and removes nothing", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, {
      taskNames: ["Trash", "Dishes"],
    });
    await harness.invokeHandler("/api/rotations", "POST", { slateId, userId });
    await saveTasks(harness, slateId, taskIds);

    const before = await todayJobs(slateId);
    expect(before).toHaveLength(2);

    // Saving the same configuration again is genuinely the same slate: ids are
    // order-independent, so nothing looks replaced.
    const saved = await saveTasks(harness, slateId, taskIds);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 0 });

    const after = await todayJobs(slateId);
    expect(after.map((job) => job.id)).toEqual(before.map((job) => job.id));
    expect(after.map((job) => job.assigned_to)).toEqual([userId, userId]);
  });

  it("an edit on a day the slate is not due creates no list", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, {
      taskNames: ["Trash"],
      frequency: "weekly",
    });

    // A weekly slate created yesterday does not occur today.
    await getDb()!
      .prepare(`UPDATE slates SET created_at = ? WHERE id = ?`)
      .run(`${yesterday()}T00:00:00.000Z`, slateId);

    const saved = await saveTasks(harness, slateId, taskIds);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 0 });
    expect(await listCount(slateId)).toBe(0);
    expect(await todayJobs(slateId)).toEqual([]);

    // ... and making it daily is an edit that creates today's work, because
    // today is now an occurrence.
    const edited = await harness.invokeHandler(
      "/api/slates/[slateId]",
      "PUT",
      { name: "Kitchen", frequency: "daily", interval: 1 },
      { slateId },
    );
    expect(edited.status).toBe(200);
    expect(edited.body.reconcile).toEqual({ added: 1, updated: 0, removed: 0, lost: 0 });
    expect(await listCount(slateId)).toBe(1);
    expect(await todayJobs(slateId)).toHaveLength(1);
  });
});

// ─── The two judgement calls, pinned ────────────────────────────────

describe("reconcile: what counts as touched (§8, and the comment decision)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("a comment or a photo is enough to keep a job from being rewritten or deleted", async () => {
    const harness = new TestHarness();
    const { householdId, userId: alice } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const bob = await addHouseholdMember(householdId, "child", "Bob");
    const { slateId, taskIds } = await slateWithTasks(harness, {
      taskNames: ["Trash", "Dishes", "Bins"],
    });
    await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: alice });
    await saveTasks(harness, slateId, taskIds);

    const jobs = await todayJobs(slateId);
    const trash = jobs.find((job) => job.name === "Trash");
    const dishes = jobs.find((job) => job.name === "Dishes");
    expect(trash.assigned_to).toBe(alice);

    // A helper says something about the chore — no status change, no points.
    const comment = await harness.invokeHandler(
      "/api/jobs/[jobId]",
      "POST",
      { content: "the bin is stuck, I will finish after lunch" },
      { jobId: trash.id },
    );
    expect(comment.status).toBe(200);

    // Proof of work on another chore.
    const photo = await harness.invokeHandler("/api/photos", "POST", {
      objectType: "job",
      objectId: dishes.id,
      url: "https://example.test/proof.jpg",
    });
    expect(photo.status).toBe(200);

    // Reassign the turn: the two rows a person has touched stay put, and only the
    // untouched one (Bins) follows the new owner.
    const moved = await harness.invokeHandler("/api/rotations", "PUT", {
      id: (await harness.invokeHandler("/api/rotations?householdId=x", "GET")).body.slates.find(
        (slate: any) => slate.id === slateId,
      ).assignments[0].id,
      slateId,
      userId: bob,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.reconcile).toEqual({ added: 0, updated: 1, removed: 0, lost: 0 });
    expect((await jobRow(trash.id)).assigned_to).toBe(alice);
    expect((await jobRow(dishes.id)).assigned_to).toBe(alice);
    const bins = jobs.find((job) => job.name === "Bins");
    expect((await jobRow(bins.id)).assigned_to).toBe(bob);

    // And taking the tasks off the slate retires the work rather than deleting
    // the words and the photo with it.
    const saved = await saveTasks(harness, slateId, [taskIds[2]]);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 2 });
    expect((await jobRow(trash.id)).status).toBe("lost");
    expect((await jobRow(dishes.id)).status).toBe("lost");
    const kept = await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM comments WHERE job_id = ?`)
      .get(trash.id) as any;
    expect(kept.n).toBe(1);
  });

  it("leaves a chore nobody scheduled alone when the slate stops wanting it today", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, {
      taskNames: ["Trash", "Dishes"],
    });
    await saveTasks(harness, slateId, taskIds);
    const before = await todayJobs(slateId);
    expect(before).toHaveLength(2);

    // A task schedule that never matches: the task is still on the slate, so the
    // job that already exists today is not a removal — an edit is not a reason to
    // throw away work that has been handed out.
    await getDb()!
      .prepare(`UPDATE tasks SET schedule = ? WHERE id = ?`)
      .run(JSON.stringify({ type: "daysOfWeek", daysOfWeek: [] }), taskIds[0]);

    const saved = await saveTasks(harness, slateId, taskIds);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 0 });
    expect((await todayJobs(slateId)).map((job) => job.id)).toEqual(before.map((job) => job.id));
  });

  it("never moves an ad-hoc job that has no slate task behind it", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Trash"] });
    await saveTasks(harness, slateId, taskIds);

    const [generated] = await todayJobs(slateId);
    const adHocId = `job-adhoc-${crypto.randomUUID()}`;
    await getDb()!
      .prepare(
        `INSERT INTO jobs (id, list_id, slate_task_id, assigned_to, name, points, status, due_date, created_at, updated_at)
         VALUES (?, ?, NULL, NULL, 'Extra: water the plants', 0, 'todo', ?, ?, ?)`,
      )
      .run(adHocId, generated.list_id, generated.due_date, new Date().toISOString(), new Date().toISOString());

    // Removing the slate's only task must not sweep the list clean.
    const saved = await saveTasks(harness, slateId, []);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 1, lost: 0 });

    expect(await jobRow(generated.id)).toBeUndefined();
    expect((await jobRow(adHocId)).name).toBe("Extra: water the plants");
  });

  it("a chore a helper claimed from the pool keeps its owner through a later edit", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const claimer = await addHouseholdMember(householdId, "child", "Claimer");
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Dishes"] });
    await getDb()!.prepare(`UPDATE slates SET assignment_mode = 'pool' WHERE id = ?`).run(slateId);
    await saveTasks(harness, slateId, taskIds);

    const [job] = await todayJobs(slateId);
    const childHarness = new TestHarness();
    const childRow = (await getDb()!
      .prepare(`SELECT email FROM users WHERE id = ?`)
      .get(claimer)) as any;
    await childHarness.invokeHandler("/api/auth/signin", "POST", {
      email: childRow.email,
      password: "test",
    });
    const claimed = await childHarness.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { claim: true },
      { jobId: job.id },
    );
    expect(claimed.status).toBe(200);
    expect(claimed.body.job.assignedTo).toBe(claimer);

    // Any later edit of the slate re-plans the same task for the open pool. The
    // plan wants `assigned_to = null`; the row says otherwise and a person put it
    // there, so reconcile leaves it (the update is guarded on `UNTOUCHED`).
    const edited = await harness.invokeHandler(
      "/api/slates/[slateId]",
      "PUT",
      { name: "Kitchen (renamed)", frequency: "daily", interval: 1 },
      { slateId },
    );
    expect(edited.status).toBe(200);
    expect(edited.body.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 0 });
    expect((await jobRow(job.id)).assigned_to).toBe(claimer);
  });
});

/**
 * The converge-insert path (§8 step 2) — the thing reconcile exists for.
 *
 * Every earlier case reaches "added" through `generateForSlateDay` creating the
 * list. This one adds work to a slate whose list already exists, which is the
 * most common thing a leader does after the morning tick, and the only path
 * where reconcile writes a job from a plan it built itself.
 */
describe("reconcile tops up an existing list (§8 step 2)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("inserts the job for a task added after the list exists", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Trash", "Dishes"] });

    // First save creates today's list with the first task only.
    const first = await saveTasks(harness, slateId, [taskIds[0]]);
    expect(first.reconcile).toEqual({ added: 1, updated: 0, removed: 0, lost: 0 });
    expect(await todayJobs(slateId)).toHaveLength(1);

    // Add the second task: the list already exists, so this is the top-up.
    const second = await saveTasks(harness, slateId, [taskIds[0], taskIds[1]]);
    expect(second.reconcile).toEqual({ added: 1, updated: 0, removed: 0, lost: 0 });

    expect(await listCount(slateId)).toBe(1); // still one list, not two
    const jobs = await todayJobs(slateId);
    expect(jobs.map((j) => j.name).sort()).toEqual(["Dishes", "Trash"]);
    expect(jobs.every((j) => j.status === "todo")).toBe(true);

    // One `list_tasks` row per slate task, and the new one carries the points.
    const listTasks = (await getDb()!
      .prepare(`SELECT slate_task_id, points_override FROM list_tasks WHERE list_id = ?`)
      .all(jobs[0].list_id)) as any[];
    expect(listTasks).toHaveLength(2);
    expect(listTasks.every((row) => row.points_override === 2)).toBe(true);

    // Idempotent: saving the same set again adds nothing.
    const third = await saveTasks(harness, slateId, [taskIds[0], taskIds[1]]);
    expect(third.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 0 });
    expect(await todayJobs(slateId)).toHaveLength(2);
  });

  it("fans a newly added cast member into an existing `all`-mode list", async () => {
    const harness = new TestHarness();
    const { householdId, userId: alice } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const bob = await addHouseholdMember(householdId, "child", "Bob");
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Own room"] });

    await harness.invokeHandler("/api/slates/[slateId]", "PUT", {
      name: "Own room",
      frequency: "daily",
      interval: 1,
      assignmentMode: "all",
    }, { slateId });
    await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: alice });
    await saveTasks(harness, slateId, taskIds);
    expect(await todayJobs(slateId)).toHaveLength(1);

    // Adding a second person to the cast gives them their own copy, today.
    const added = await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: bob });
    expect(added.body.reconcile).toEqual({ added: 1, updated: 0, removed: 0, lost: 0 });

    const jobs = await todayJobs(slateId);
    expect(jobs.map((j) => j.assigned_to).sort()).toEqual([alice, bob].sort());
    expect(new Set(jobs.map((j) => j.generation_slot)).size).toBe(2);
  });

  it("reconciles the slate a rotation was moved OFF, not just the destination", async () => {
    const harness = new TestHarness();
    const { householdId, userId: alice } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const bob = await addHouseholdMember(householdId, "child", "Bob");

    const kitchen = await slateWithTasks(harness, { name: "Kitchen", taskNames: ["Bins"] });
    const garden = await slateWithTasks(harness, { name: "Garden", taskNames: ["Weeds"] });

    const rotation = await harness.invokeHandler("/api/rotations", "POST", {
      slateId: kitchen.slateId,
      userId: alice,
    });
    await saveTasks(harness, kitchen.slateId, kitchen.taskIds);
    await saveTasks(harness, garden.slateId, garden.taskIds);

    // Alice still owns today's Kitchen chore.
    expect((await todayJobs(kitchen.slateId))[0].assigned_to).toBe(alice);

    // The board's drag-and-drop posts `{ id, slateId }` to move her elsewhere.
    await harness.invokeHandler("/api/rotations", "PUT", {
      id: rotation.body.id,
      slateId: garden.slateId,
      userId: bob,
    });

    // The slate she left must not keep handing her today's chore.
    const kitchenJobs = await todayJobs(kitchen.slateId);
    expect(kitchenJobs).toHaveLength(1);
    expect(kitchenJobs[0].assigned_to).toBeNull();
  });

  it("treats a pending review as touch, so the job is not reassigned or deleted", async () => {
    const harness = new TestHarness();
    const { householdId, userId: alice } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Bins"] });

    await saveTasks(harness, slateId, taskIds);
    const [job] = await todayJobs(slateId);

    // A review is a person's record against this job (§8's "touched" list should
    // include it; the row is what a leader reads before approving).
    await getDb()!
      .prepare(
        `INSERT INTO reviews (id, job_id, household_id, status, notes, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', 'check the back gate too', ?, ?)`,
      )
      .run(`review-${crypto.randomUUID()}`, job.id, householdId, new Date().toISOString(), new Date().toISOString());

    const saved = await saveTasks(harness, slateId, []);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 1 });
    expect((await jobRow(job.id)).status).toBe("lost");
    expect(alice).toBeTruthy();
  });

  it("a resolved review no longer protects the job", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Bins"] });

    await saveTasks(harness, slateId, taskIds);
    const [job] = await todayJobs(slateId);

    // Same row as above, but decided: a rejected takeover (or an expired one) is
    // history, not a permanent freeze on a chore nobody has touched.
    await getDb()!
      .prepare(
        `INSERT INTO reviews (id, job_id, household_id, kind, status, notes, created_at, updated_at)
         VALUES (?, ?, ?, 'takeover', 'rejected', 'asked for it, was told no', ?, ?)`,
      )
      .run(`review-${crypto.randomUUID()}`, job.id, householdId, new Date().toISOString(), new Date().toISOString());

    const saved = await saveTasks(harness, slateId, []);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 1, lost: 0 });
    expect(await jobRow(job.id)).toBeUndefined();
  });

  it("a resolved review no longer protects the job from reassignment", async () => {
    const harness = new TestHarness();
    const { householdId, userId: alice } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const bob = await addHouseholdMember(householdId, "child", "Bob");
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Bins"] });

    await saveTasks(harness, slateId, taskIds);
    const assigned = await harness.invokeHandler("/api/rotations", "POST", {
      slateId,
      userId: alice,
    });
    expect(assigned.status).toBe(201);
    const [job] = await todayJobs(slateId);
    expect(job.assigned_to).toBe(alice);

    // Decided, with no history of its own: the point is that a resolved review
    // alone no longer marks the row touched.
    await getDb()!
      .prepare(
        `INSERT INTO reviews (id, job_id, household_id, kind, status, created_at, updated_at)
         VALUES (?, ?, ?, 'takeover', 'expired', ?, ?)`,
      )
      .run(
        `review-${crypto.randomUUID()}`,
        job.id,
        householdId,
        new Date().toISOString(),
        new Date().toISOString(),
      );

    // The UPDATE path re-asserts the same `UNTOUCHED` as the DELETE path: the
    // turn reaches today's job instead of waiting for tomorrow.
    const moved = await harness.invokeHandler("/api/rotations", "PUT", {
      id: assigned.body.id,
      slateId,
      userId: bob,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.reconcile).toEqual({ added: 0, updated: 1, removed: 0, lost: 0 });
    expect((await jobRow(job.id)).assigned_to).toBe(bob);
  });
});

/**
 * Resolved 1 Dec 2026, decision 1: history rows stay (§5/§16.10), but a takeover
 * decision that moved no work must not count as a touch. These cases use a real
 * `applyReview` history row, not a hand-inserted review with no history — the
 * earlier mirror tests only proved the review-status half of the narrowing.
 */
describe("reconcile: takeover decisions and UNTOUCHED (§9)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  for (const [decision, source, action] of [
    ["rejected", "leader", "takeover_rejected"],
    ["cancelled", "requester", "takeover_withdrawn"],
    ["expired", "system", "takeover_expired"],
  ] as const) {
    it(`a real ${decision} takeover leaves the job untouched, so the edit removes it`, async () => {
      const harness = new TestHarness();
      const { householdId, userId: alice } = await signInAndGetHousehold(harness);
      await useUtcHousehold(householdId);
      const bob = await addHouseholdMember(householdId, "child", "Bob");
      const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Bins"] });
      await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: alice });
      await saveTasks(harness, slateId, taskIds);

      const [job] = await todayJobs(slateId);
      expect(job.assigned_to).toBe(alice);

      const reviewId = `rev-${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      await getDb()!
        .prepare(
          `INSERT INTO reviews (id, job_id, household_id, kind, requested_by, from_assignee, to_assignee, status, created_at, updated_at)
           VALUES (?, ?, ?, 'takeover', ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(reviewId, job.id, householdId, bob, alice, bob, now, now);

      const decided = await applyReview(reviewId, decision, {
        actorId: decision === "expired" ? null : alice,
        source,
      });
      expect(decided.applied).toBe(true);
      expect((await historyFor(job.id)).map((row) => row.action)).toContain(action);

      // The decision wrote history, but it moved no work: the chore is still
      // nobody-has-touched-it for reconcile's purposes. Only `takeover_approved`
      // (below) may count as a touch.
      const saved = await saveTasks(harness, slateId, []);
      expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 1, lost: 0 });
      expect(await jobRow(job.id)).toBeUndefined();
    });
  }

  it("a takeover_approved history row still counts as a touch and keeps the new owner", async () => {
    const harness = new TestHarness();
    const { householdId, userId: alice } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const bob = await addHouseholdMember(householdId, "child", "Bob");
    const carol = await addHouseholdMember(householdId, "child", "Carol");
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Bins"] });
    const rotation = await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: alice });
    await saveTasks(harness, slateId, taskIds);

    const [job] = await todayJobs(slateId);
    expect(job.assigned_to).toBe(alice);

    const reviewId = `rev-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await getDb()!
      .prepare(
        `INSERT INTO reviews (id, job_id, household_id, kind, requested_by, from_assignee, to_assignee, status, created_at, updated_at)
         VALUES (?, ?, ?, 'takeover', ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(reviewId, job.id, householdId, bob, alice, bob, now, now);

    const decision = await applyReview(reviewId, "approved", {
      actorId: alice,
      source: "leader",
    });
    expect(decision.changedJobId).toBe(job.id);
    expect((await jobRow(job.id)).assigned_to).toBe(bob);
    expect((await historyFor(job.id)).map((row) => row.action)).toContain("takeover_approved");

    // Moving the turn to Carol would reassign an untouched row. This row moved
    // work, so it is touched and keeps Bob.
    const moved = await harness.invokeHandler("/api/rotations", "PUT", {
      id: rotation.body.id,
      slateId,
      userId: carol,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 0 });
    expect((await jobRow(job.id)).assigned_to).toBe(bob);
  });

  it("a pending takeover freezes a job whose task left the slate, and the freeze ends with the request", async () => {
    const harness = new TestHarness();
    const { householdId, userId: alice } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const bob = await addHouseholdMember(householdId, "child", "Bob");
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Bins"] });
    await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: alice });
    await saveTasks(harness, slateId, taskIds);

    const [job] = await todayJobs(slateId);
    const reviewId = `rev-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await getDb()!
      .prepare(
        `INSERT INTO reviews (id, job_id, household_id, kind, requested_by, from_assignee, to_assignee, status, created_at, updated_at)
         VALUES (?, ?, ?, 'takeover', ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(reviewId, job.id, householdId, bob, alice, bob, now, now);

    // `retireJob` is shared with reconcile's `REMOVED_FROM_SLATE` path, so the
    // human's freeze reaches this one too: a live request keeps the job open
    // instead of losing it in the same edit that removed its task.
    const saved = await saveTasks(harness, slateId, []);
    expect(saved.reconcile).toEqual({ added: 0, updated: 0, removed: 0, lost: 0 });
    expect((await jobRow(job.id)).status).toBe("todo");
    expect((await historyFor(job.id)).map((row) => row.action)).not.toContain("lost");

    // Bounded, not permanent: once the request is decided the job is untouched
    // again, and the next edit applies the ordinary rule for a task that left.
    await applyReview(reviewId, "expired", { actorId: null, source: "system" });
    expect(await reconcileSlateToday(slateId, householdId)).toEqual({
      added: 0,
      updated: 0,
      removed: 1,
      lost: 0,
    });
    expect(await jobRow(job.id)).toBeUndefined();
  });
});

describe("pricing snapshots on reconcile", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("re-prices an untouched todo row when adjustment or boost changes", async () => {
    const harness = new TestHarness();
    const { householdId, userId: alice } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Dishes"] });
    await getDb()!.prepare(`UPDATE tasks SET points = 10 WHERE id = ?`).run(taskIds[0]);
    await saveTasks(harness, slateId, taskIds);
    await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: alice });

    const st = (await getDb()!
      .prepare(`SELECT id FROM slate_tasks WHERE slate_id = ? AND task_id = ?`)
      .get(slateId, taskIds[0])) as any;
    let job = (await todayJobs(slateId))[0];
    expect(job).toMatchObject({ points_base: 10, points_adjustment: 0, points_bonus_pct: 0, points: 10 });

    await getDb()!
      .prepare(`INSERT INTO slate_task_user_adjustments (slate_task_id, user_id, adjustment) VALUES (?, ?, 5)`)
      .run(st.id, alice);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(alice, householdId);

    const priced = await saveTasks(harness, slateId, taskIds);
    expect(priced.reconcile).toEqual({ added: 0, updated: 1, removed: 0, lost: 0 });
    job = await jobRow(job.id);
    expect(job).toMatchObject({
      points_base: 10,
      points_adjustment: 5,
      points_bonus_pct: 20,
      points: 18,
    });

    // Boost off re-prices to the boosted-disabled amount, keeping the adjustment.
    await getDb()!
      .prepare(`UPDATE household_points_settings SET boost_enabled = false WHERE household_id = ?`)
      .run(householdId);
    await saveTasks(harness, slateId, taskIds);
    job = await jobRow(job.id);
    expect(job).toMatchObject({ points_adjustment: 5, points_bonus_pct: 0, points: 15 });

    // Clearing the adjustment returns to the base.
    await getDb()!
      .prepare(`UPDATE slate_task_user_adjustments SET adjustment = 0 WHERE slate_task_id = ? AND user_id = ?`)
      .run(st.id, alice);
    await saveTasks(harness, slateId, taskIds);
    job = await jobRow(job.id);
    expect(job).toMatchObject({ points_adjustment: 0, points: 10 });
  });

  it("does not re-price a doing, done or lost row", async () => {
    const harness = new TestHarness();
    const { householdId, userId: alice } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Dishes"] });
    await getDb()!.prepare(`UPDATE tasks SET points = 10 WHERE id = ?`).run(taskIds[0]);
    await saveTasks(harness, slateId, taskIds);
    await harness.invokeHandler("/api/rotations", "POST", { slateId, userId: alice });

    const st = (await getDb()!
      .prepare(`SELECT id FROM slate_tasks WHERE slate_id = ? AND task_id = ?`)
      .get(slateId, taskIds[0])) as any;
    const jobId = (await todayJobs(slateId))[0].id;

    for (const status of ["doing", "done", "lost"]) {
      await getDb()!.prepare(`UPDATE jobs SET status = ? WHERE id = ?`).run(status, jobId);
      await getDb()!
        .prepare(`UPDATE slate_task_user_adjustments SET adjustment = 9 WHERE slate_task_id = ? AND user_id = ?`)
        .run(st.id, alice);
      await saveTasks(harness, slateId, taskIds);

      expect(await jobRow(jobId)).toMatchObject({
        status,
        points_base: 10,
        points_adjustment: 0,
        points: 10,
      });
    }
  });

  it("propagates verify_required on initial generation and reconcile update", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);
    const { slateId, taskIds } = await slateWithTasks(harness, { taskNames: ["Mow the lawn"] });

    // Mark task verify_required = 1 before first generation.
    await getDb()!.prepare(`UPDATE tasks SET verify_required = 1 WHERE id = ?`).run(taskIds[0]);
    await saveTasks(harness, slateId, taskIds);

    let jobs = await todayJobs(slateId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].verify_required).toBe(1);

    // Turning verify_required back off updates an untouched todo row on reconcile.
    await getDb()!.prepare(`UPDATE tasks SET verify_required = 0 WHERE id = ?`).run(taskIds[0]);
    await saveTasks(harness, slateId, taskIds);
    jobs = await todayJobs(slateId);
    expect(jobs[0].verify_required).toBe(0);

    // Adding a second verify_required task on an existing list creates its job with verify_required = 1.
    const second = await harness.invokeHandler("/api/tasks", "POST", {
      name: "Deep clean kitchen",
      points: 5,
      verifyRequired: true,
    });
    expect(second.status).toBe(200);
    await saveTasks(harness, slateId, [...taskIds, second.body.id]);
    jobs = await todayJobs(slateId);
    const addedJob = jobs.find((j) => j.name === "Deep clean kitchen");
    expect(addedJob?.verify_required).toBe(1);
  });

  it("propagates verifyRequired on POST /api/jobs for one-off chores", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);

    const res = await harness.invokeHandler("/api/jobs", "POST", {
      name: "One-off review chore",
      points: 5,
      verifyRequired: true,
    });
    expect(res.status).toBe(200);
    expect(res.body.verify_required).toBe(1);
  });
});
