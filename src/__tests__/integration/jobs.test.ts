import { describe, it, expect, beforeEach, vi } from "vitest";
import { TestHarness } from "./harness";
import { resetDb, getDb } from "@/db";
import * as assignmentModule from "@/lib/jobAssignment";
import {
  signInAndGetHousehold,
  signInAsChild,
  createListFixture,
  clearGeneratedLists,
  addHouseholdMember,
} from "./fixtures";
import { retireJob } from "@/lib/retirement";
import { hashToken } from "@/lib/session";

async function pointsOf(userId: string): Promise<number> {
  const row = await getDb()!.prepare(`SELECT points_total FROM memberships WHERE user_id = ?`).get(userId) as any;
  return row?.points_total ?? 0;
}

/** A task wired to its own slate, optionally with a per-slate points override. */
async function seedSlateTask(
  harness: TestHarness,
  name: string,
  points: number,
  override?: number,
): Promise<string> {
  const task = await harness.invokeHandler("/api/tasks", "POST", { name, points });
  expect(task.status).toBe(200);
  const slate = await harness.invokeHandler("/api/slates", "POST", { name: `${name} slate` });
  expect(slate.status).toBe(201);
  const set = await harness.invokeHandler(
    "/api/slates/[slateId]/tasks", "PUT", { explicitTaskIds: [task.body.id] }, { slateId: slate.body.id },
  );
  expect(set.status).toBe(200);
  // The tasks PUT reconciles today's list; this case seeds its own jobs.
  await clearGeneratedLists(slate.body.id);
  const row = await getDb()!.prepare(`SELECT id FROM slate_tasks WHERE slate_id = ?`).get(slate.body.id) as any;
  if (override !== undefined) {
    await getDb()!.prepare(`UPDATE slate_tasks SET points_override = ? WHERE id = ?`).run(override, row.id);
  }
  return row.id as string;
}

async function jobCountNamed(listId: string, name: string): Promise<number> {
  const row = await getDb()!
    .prepare(`SELECT count(*)::int AS n FROM jobs WHERE list_id = ? AND name = ?`)
    .get(listId, name) as any;
  return row.n;
}

async function jobRow(jobId: string): Promise<any> {
  return await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
}

/** Give a harness a real PIN session, so `isRestrictedSession` sees a child. */
async function giveKidSession(harness: TestHarness, householdId: string, userId: string): Promise<void> {
  const db = getDb()!;
  const membership = (await db
    .prepare(`SELECT id FROM memberships WHERE user_id = ? AND household_id = ?`)
    .get(userId, householdId)) as { id: string };
  const token = `token-${crypto.randomUUID()}`;
  const now = new Date();
  await db
    .prepare(
      `INSERT INTO sessions (id, kind, membership_id, household_id, mode, token_hash, device_label,
                             created_at, last_seen_at, expires_at, revoked_at)
       VALUES (?, 'kid', ?, ?, 'own', ?, 'jobs-test', ?, ?, ?, NULL)`,
    )
    .run(
      `sess-${crypto.randomUUID()}`,
      membership.id,
      householdId,
      hashToken(token),
      now.toISOString(),
      now.toISOString(),
      new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
    );
  harness.getCookieJar().set("cs-kid", token);
}

describe("Jobs API Integration", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("POST /api/jobs requires a name when no listId is given", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const res = await harness.invokeHandler("/api/jobs", "POST", {});
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/name/);
  });

  it("POST /api/jobs rejects a list from another household", async () => {
    const other = new TestHarness();
    const otherIdentity = await signInAndGetHousehold(other, "other@choretle.dev");
    const foreignList = await createListFixture(otherIdentity.householdId);

    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const res = await harness.invokeHandler("/api/jobs", "POST", { listId: foreignList, name: "Sneaky" });
    expect(res.status).toBe(404);
  });

  it("POST /api/jobs creates a job inside the caller's list", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);

    const res = await harness.invokeHandler("/api/jobs", "POST", {
      listId,
      name: "Walk the dog",
      points: 5,
    });

    expect(res.status).toBe(200);
    expect(res.body.list_id).toBe(listId);
    expect(res.body.name).toBe("Walk the dog");
  });

  it("PUT /api/jobs/[jobId] walks todo -> doing -> done and pays points once", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);

    const created = await harness.invokeHandler("/api/jobs", "POST", {
      listId, name: "Dishes", points: 10, assignedTo: userId,
    });
    const jobId = created.body.id;

    const doing = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    expect(doing.status).toBe(200);
    expect(doing.body.job.status).toBe("doing");

    const done = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(done.status).toBe(200);
    expect(done.body.job.status).toBe("done");
    expect(done.body.job.completedAt).toBeTruthy();
    // Work 10 + the self-assignment fee floor(10 × 25%) = 2.
    expect(await pointsOf(userId)).toBe(12);

    // done is terminal: no second payout, no status change
    const again = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(again.status).toBe(400);
    const reopen = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "todo" }, { jobId });
    expect(reopen.status).toBe(400);
    expect(await pointsOf(userId)).toBe(12);
  });

  it("PUT /api/jobs/[jobId] rejects an unknown status", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    const created = await harness.invokeHandler("/api/jobs", "POST", { listId, name: "Odd", points: 1 });

    const res = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "banana" }, { jobId: created.body.id });
    expect(res.status).toBe(400);
  });

  it("POST /api/jobs with a listId refuses a child's arbitrary points and assignee", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const listId = await createListFixture(householdId);
    const { harness: child, childId } = await signInAsChild(householdId);

    const res = await child.invokeHandler("/api/jobs", "POST", {
      listId,
      name: "Self-awarded bonus",
      points: 999,
      assignedTo: childId,
    });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Parent access required");
    expect(await jobCountNamed(listId, "Self-awarded bonus")).toBe(0);
  });

  it("POST /api/jobs refuses a child's one-off before creating its hidden list", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const { harness: child } = await signInAsChild(householdId);

    const res = await child.invokeHandler("/api/jobs", "POST", { name: "Sneaky one-off" });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Parent access required");
    // The hidden one-off list is a write; a refused request must not perform it.
    const hidden = await getDb()!
      .prepare(`SELECT id FROM lists WHERE household_id = ? AND slate_id = ?`)
      .get(householdId, `one-off-${householdId}`);
    expect(hidden).toBeUndefined();
  });

  it("POST /api/jobs refuses a one-off with a foreign assignee before creating its list", async () => {
    const other = new TestHarness();
    const otherIdentity = await signInAndGetHousehold(other, "other@choretle.dev");

    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);

    const res = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Foreign one-off", assignedTo: otherIdentity.userId,
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("assignedTo must be a member of your household");
    const hidden = await getDb()!
      .prepare(`SELECT id FROM lists WHERE household_id = ? AND slate_id = ?`)
      .get(householdId, `one-off-${householdId}`);
    expect(hidden).toBeUndefined();
  });

  it("POST /api/jobs with a listId refuses an assignee from another household", async () => {
    const other = new TestHarness();
    const otherIdentity = await signInAndGetHousehold(other, "other@choretle.dev");

    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);

    const res = await harness.invokeHandler("/api/jobs", "POST", {
      listId,
      name: "Foreign assignee",
      points: 999,
      assignedTo: otherIdentity.userId,
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("assignedTo must be a member of your household");
    expect(await jobCountNamed(listId, "Foreign assignee")).toBe(0);
  });

  it("POST /api/jobs with a listId derives points from the slate task, not the client", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);

    const inherited = await seedSlateTask(harness, "Inherits task points", 5);
    const overridden = await seedSlateTask(harness, "Has an override", 8, 3);
    const zeroed = await seedSlateTask(harness, "Explicit zero", 8, 0);

    const fromTask = await harness.invokeHandler("/api/jobs", "POST", {
      listId, name: "Inherits", points: 999, slateTaskId: inherited,
    });
    expect(fromTask.status).toBe(200);
    expect(fromTask.body.points).toBe(5);

    const fromOverride = await harness.invokeHandler("/api/jobs", "POST", {
      listId, name: "Overridden", points: 999, slateTaskId: overridden,
    });
    expect(fromOverride.status).toBe(200);
    expect(fromOverride.body.points).toBe(3);

    const fromZero = await harness.invokeHandler("/api/jobs", "POST", {
      listId, name: "Zeroed", points: 999, slateTaskId: zeroed,
    });
    expect(fromZero.status).toBe(200);
    expect(fromZero.body.points).toBe(0);
  });

  it("POST /api/jobs with a listId keeps a leader's ad-hoc points", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);

    const res = await harness.invokeHandler("/api/jobs", "POST", {
      listId, name: "Ad-hoc chore", points: 7,
    });

    expect(res.status).toBe(200);
    expect(res.body.points).toBe(7);
  });

  it("POST /api/jobs records assigned_by and applies the assignee's boost", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(userId, householdId);

    const res = await harness.invokeHandler("/api/jobs", "POST", {
      listId, name: "Boosted", points: 10, assignedTo: userId,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      assigned_by: userId,
      points_base: 10,
      points_adjustment: 0,
      points_bonus_pct: 20,
      points: 12,
    });
  });

  it("POST /api/jobs applies a slate-task adjustment to the assignee", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    const slateTaskId = await seedSlateTask(harness, "Adjusted", 10);
    await getDb()!
      .prepare(
        `INSERT INTO slate_task_user_adjustments (slate_task_id, user_id, adjustment)
         VALUES (?, ?, 5)`,
      )
      .run(slateTaskId, userId);

    const res = await harness.invokeHandler("/api/jobs", "POST", {
      listId, name: "Adjusted job", points: 999, slateTaskId, assignedTo: userId,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      points_base: 10,
      points_adjustment: 5,
      points_bonus_pct: 0,
      points: 15,
    });
  });

  it("POST /api/jobs gives a pool job no adjustment or boost", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(userId, householdId);

    const res = await harness.invokeHandler("/api/jobs", "POST", {
      listId, name: "Pool job", points: 10,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      assigned_by: userId,
      points_base: 10,
      points_adjustment: 0,
      points_bonus_pct: 0,
      points: 10,
    });
  });

  it("POST /api/jobs treats a one-off's leader points as the base", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(userId, householdId);

    const res = await harness.invokeHandler("/api/jobs", "POST", {
      name: "One-off boosted", points: 15, assignedTo: userId,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      points_base: 15,
      points_adjustment: 0,
      points_bonus_pct: 20,
      points: 18,
    });
  });

  it("claiming a pool job re-prices for the claimant and records assigned_by", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const listId = await createListFixture(householdId);
    const slateTaskId = await seedSlateTask(leader, "Claimable", 10);
    const created = await leader.invokeHandler("/api/jobs", "POST", {
      listId, name: "Pool claim", points: 10, slateTaskId,
    });
    expect(created.status).toBe(200);
    const jobId = created.body.id;
    await getDb()!
      .prepare(
        `UPDATE jobs SET assigned_to = NULL, assigned_by = NULL,
                points_base = 10, points_adjustment = 0, points_bonus_pct = 0, points = 10
          WHERE id = ?`,
      )
      .run(jobId);
    await getDb()!
      .prepare(
        `INSERT INTO slate_task_user_adjustments (slate_task_id, user_id, adjustment)
         VALUES (?, ?, 3)`,
      )
      .run(slateTaskId, childId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 10 WHERE user_id = ? AND household_id = ?`)
      .run(childId, householdId);

    const claimed = await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { claim: true }, { jobId });
    expect(claimed.status).toBe(200);

    const row = await jobRow(jobId);
    expect(row).toMatchObject({
      assigned_to: childId,
      assigned_by: childId,
      points_base: 10,
      points_adjustment: 3,
      points_bonus_pct: 10,
      points: 14, // floor((10 + 3) × 1.10)
    });
  });

  it("reassigning a todo job re-prices it for the new owner, with or without a base override", async () => {
    const parent = new TestHarness();
    const { householdId, userId: parentId } = await signInAndGetHousehold(parent);
    const listId = await createListFixture(householdId);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(bobId, householdId);

    const created = await parent.invokeHandler("/api/jobs", "POST", {
      listId, name: "Re-priced", points: 10, assignedTo: aliceId,
    });
    const jobId = created.body.id;
    await getDb()!
      .prepare(`UPDATE jobs SET points_base = 10 WHERE id = ?`)
      .run(jobId);

    const moved = await parent.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "doing", assignedTo: bobId },
      { jobId },
    );
    expect(moved.status).toBe(200);
    expect(await jobRow(jobId)).toMatchObject({
      assigned_to: bobId,
      assigned_by: parentId,
      points_base: 10,
      points_bonus_pct: 20,
      points: 12,
    });

    const overridden = await parent.invokeHandler("/api/jobs/[jobId]", "PUT", {
      status: "under_review",
      points: 99,
    }, { jobId });
    expect(overridden.status).toBe(200);
    // The base only changes on a todo row; doing/under_review keep their snapshot.
    expect(await jobRow(jobId)).toMatchObject({ points_base: 10, points: 12 });
  });

  it("overrides the base when reassigning a todo job", async () => {
    const parent = new TestHarness();
    const { householdId, userId: parentId } = await signInAndGetHousehold(parent);
    const listId = await createListFixture(householdId);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const created = await parent.invokeHandler("/api/jobs", "POST", {
      listId, name: "New base", points: 10, assignedTo: aliceId,
    });
    const jobId = created.body.id;

    const moved = await parent.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "doing", assignedTo: bobId, points: 20 },
      { jobId },
    );
    expect(moved.status).toBe(200);

    expect(await jobRow(jobId)).toMatchObject({
      assigned_to: bobId,
      assigned_by: parentId,
      points_base: 20,
      points: 20,
    });
  });

  it("normalizes a manual base override: numeric strings, floats and negatives", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const listId = await createListFixture(householdId);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");

    const cases: Array<{ points: unknown; expected: number }> = [
      { points: "12.9", expected: 12 },
      { points: -5, expected: 0 },
      { points: undefined, expected: 10 },
    ];

    for (const { points, expected } of cases) {
      const created = await parent.invokeHandler("/api/jobs", "POST", {
        listId, name: `Override ${String(points)}`, points: 10, assignedTo: aliceId,
      });
      const jobId = created.body.id;
      const body: Record<string, unknown> = { status: "doing", assignedTo: bobId };
      if (points !== undefined) body.points = points;
      const moved = await parent.invokeHandler("/api/jobs/[jobId]", "PUT", body, { jobId });
      expect(moved.status).toBe(200);
      expect((await jobRow(jobId)).points_base).toBe(expected);
    }
  });

  it("collection PUT refuses a leader's unassigned under_review but auto-claims a restricted session", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Pool submit", points: 5 });
    const jobId = created.body.id;
    const { harness: child, childId } = await signInAsChild(householdId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(childId, householdId);

    expect((await parent.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "doing" })).status).toBe(200);
    const leader = await parent.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "under_review" });
    expect(leader.status).toBe(409);

    const kid = await child.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "under_review" });
    expect(kid.status).toBe(200);
    expect(await jobRow(jobId)).toMatchObject({
      status: "under_review",
      assigned_to: childId,
      assigned_by: childId,
      points_base: 5,
      points_adjustment: 0,
      points_bonus_pct: 20,
      points: 6,
    });
    const review = (await getDb()!
      .prepare(`SELECT requested_by, status FROM reviews WHERE job_id = ? AND kind = 'completion'`)
      .get(jobId)) as any;
    expect(review).toMatchObject({ requested_by: childId, status: "pending" });
  });

  it("collection PUT done on an unassigned job: leader 409, restricted auto-claims and pays", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const { harness: child, childId } = await signInAsChild(householdId);

    const leaderJob = await parent.invokeHandler("/api/jobs", "POST", { name: "Leader pool done", points: 5 });
    const refused = await parent.invokeHandler("/api/jobs", "PUT", { id: leaderJob.body.id, status: "done" });
    expect(refused.status).toBe(409);
    expect((await jobRow(leaderJob.body.id)).status).toBe("todo");

    const childJob = await parent.invokeHandler("/api/jobs", "POST", { name: "Child pool done", points: 5 });
    const done = await child.invokeHandler("/api/jobs", "PUT", { id: childJob.body.id, status: "done" });
    expect(done.status).toBe(200);
    expect(await jobRow(childJob.body.id)).toMatchObject({
      status: "done",
      assigned_to: childId,
      assigned_by: childId,
    });
    expect(await pointsOf(childId)).toBe(6); // 5 work + 1 self-assignment fee
  });

  it("collection PUT done refuses a verify_required job to a non-approver", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const { harness: child, childId } = await signInAsChild(householdId);
    const created = await parent.invokeHandler("/api/jobs", "POST", {
      name: "Needs a check",
      points: 5,
      assignedTo: childId,
    });
    const jobId = created.body.id;
    await getDb()!.prepare(`UPDATE jobs SET verify_required = 1 WHERE id = ?`).run(jobId);

    // The old collection route was the one `done` path with no approval gate.
    const denied = await child.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "done" });
    expect(denied.status).toBe(403);
    expect((await jobRow(jobId)).status).toBe("todo");
    expect(await pointsOf(childId)).toBe(0);

    // A parent (approver) may still close it directly, as on the job route.
    const allowed = await parent.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "done" });
    expect(allowed.status).toBe(200);
    expect((await jobRow(jobId)).status).toBe("done");
  });

  it("reassigning a doing job moves owner and assigner but keeps its price", async () => {
    const parent = new TestHarness();
    const { householdId, userId: parentId } = await signInAndGetHousehold(parent);
    const listId = await createListFixture(householdId);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(bobId, householdId);
    const created = await parent.invokeHandler("/api/jobs", "POST", {
      listId, name: "Locked price", points: 10, assignedTo: aliceId,
    });
    const jobId = created.body.id;
    await getDb()!.prepare(`UPDATE jobs SET status = 'doing' WHERE id = ?`).run(jobId);

    const moved = await parent.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "under_review", assignedTo: bobId, points: 99 },
      { jobId },
    );
    expect(moved.status).toBe(200);

    expect(await jobRow(jobId)).toMatchObject({
      status: "under_review",
      assigned_to: bobId,
      assigned_by: parentId,
      points_base: 10,
      points_bonus_pct: 0,
      points: 10,
    });
  });

  it("PUT /api/jobs/[jobId] refuses to reassign a done chore", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const otherId = await addHouseholdMember(householdId, "child", "Other");
    const created = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Finished chore", points: 5, assignedTo: userId,
    });
    const jobId = created.body.id;
    const done = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(done.status).toBe(200);

    const res = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing", assignedTo: otherId }, { jobId });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("Closed chores cannot be reassigned or re-priced.");
    const row = await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
    expect(row.assigned_to).toBe(userId);
    expect(row.points).toBe(5);
  });

  it("PUT /api/jobs/[jobId] refuses to reassign a lost chore", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const otherId = await addHouseholdMember(householdId, "child", "Other");
    const created = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Abandoned chore", points: 5, assignedTo: userId,
    });
    const jobId = created.body.id;
    expect(await retireJob(getDb()!, jobId, "superseded")).toBe(true);

    const res = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing", assignedTo: otherId }, { jobId });

    expect(res.status).toBe(409);
    const row = await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
    expect(row.status).toBe("lost");
    expect(row.assigned_to).toBe(userId);
    expect(row.points).toBe(5);
  });

  it("PUT /api/jobs/[jobId] refuses to re-price a done chore", async () => {
    const harness = new TestHarness();
    const { userId } = await signInAndGetHousehold(harness);
    const created = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Priced chore", points: 5, assignedTo: userId,
    });
    const jobId = created.body.id;
    await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    const res = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing", points: 999 }, { jobId });

    expect(res.status).toBe(409);
    const row = await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
    expect(row.points).toBe(5);
    expect(await pointsOf(userId)).toBe(6); // 5 work + 1 self-assignment fee
  });

  it("POST /api/jobs keeps the leader's points on a one-off with a slateTaskId", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const slateTaskId = await seedSlateTask(harness, "One-off slate task", 5);

    // §2.1: a one-off assignment changes the job's base for that occurrence only.
    // The no-list path is canAuthor-gated, so the leader's amount is deliberate.
    const res = await harness.invokeHandler("/api/jobs", "POST", {
      name: "One-off with a task link", points: 999, slateTaskId,
    });

    expect(res.status).toBe(200);
    expect(res.body.points).toBe(999);
  });

  it("collection PUT refuses a restricted session moving another member's job", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const listId = await createListFixture(householdId);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const created = await parent.invokeHandler("/api/jobs", "POST", {
      listId, name: "Alice's chore", points: 5, assignedTo: aliceId,
    });
    const jobId = created.body.id;

    const bob = new TestHarness();
    await giveKidSession(bob, householdId, bobId);
    const denied = await bob.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "doing" });
    expect(denied.status).toBe(404);
    expect((await jobRow(jobId)).status).toBe("todo");

    // A parent (not a restricted session) may still move it.
    const allowed = await parent.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "doing" });
    expect(allowed.status).toBe(200);
    expect((await jobRow(jobId)).status).toBe("doing");
  });

  it("job PUT answers 409 when the guarded reassignment loses the race", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    const otherId = await addHouseholdMember(householdId, "child", "Other");
    const created = await harness.invokeHandler("/api/jobs", "POST", {
      listId, name: "Racy reassignment", points: 5, assignedTo: userId,
    });
    const jobId = created.body.id;

    const spy = vi.spyOn(assignmentModule, "reassignJob").mockResolvedValueOnce(false);
    try {
      const res = await harness.invokeHandler(
        "/api/jobs/[jobId]", "PUT", { status: "doing", assignedTo: otherId }, { jobId },
      );
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("This chore changed while you were editing; refresh and try again.");
      expect((await jobRow(jobId)).assigned_to).toBe(userId);
    } finally {
      spy.mockRestore();
    }
  });

  it("collection PUT answers 409 when the guarded status write loses the race", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    const created = await harness.invokeHandler("/api/jobs", "POST", {
      listId, name: "Racy status", points: 5, assignedTo: userId,
    });
    const jobId = created.body.id;

    const spy = vi.spyOn(assignmentModule, "advanceJobStatus").mockResolvedValueOnce(false);
    try {
      const res = await harness.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "doing" });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("This chore changed while you were editing; refresh and try again.");
      expect((await jobRow(jobId)).status).toBe("todo");
    } finally {
      spy.mockRestore();
    }
  });

  it("GET /api/jobs does not leak another household's list", async () => {
    const other = new TestHarness();
    const otherIdentity = await signInAndGetHousehold(other, "other@choretle.dev");
    const foreignList = await createListFixture(otherIdentity.householdId);

    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const res = await harness.invokeHandler(`/api/jobs?listId=${foreignList}`, "GET");
    expect(res.status).toBe(404);
  });
});
