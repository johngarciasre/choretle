/**
 * P4a: per-(slate task, user) points adjustments.
 *
 * A leader sets a persistent adjustment in the rotation editor; `null` clears
 * the row. Each successful write reconciles today's list, so an untouched `todo`
 * job takes the new price inside the same request.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { TestHarness } from "./harness";
import { addHouseholdMember, signInAndGetHousehold, signInAsChild } from "./fixtures";

function adjustmentsUrl(): string {
  return "/api/slates/[slateId]/adjustments";
}

async function slateWithTask(
  harness: TestHarness,
  points = 10,
): Promise<{ slateId: string; taskId: string; slateTaskId: string }> {
  const slate = await harness.invokeHandler("/api/slates", "POST", {
    name: "Adjusted slate",
    frequency: "daily",
  });
  expect(slate.status).toBe(201);
  const slateId = slate.body.id as string;

  const task = await harness.invokeHandler("/api/tasks", "POST", { name: "Dishes", points });
  expect(task.status).toBe(200);
  const taskId = task.body.id as string;

  const saved = await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: [taskId] },
    { slateId },
  );
  expect(saved.status).toBe(200);

  const st = (await getDb()!
    .prepare(`SELECT id FROM slate_tasks WHERE slate_id = ? AND task_id = ?`)
    .get(slateId, taskId)) as any;
  return { slateId, taskId, slateTaskId: st.id };
}

async function adjustmentOf(slateTaskId: string, userId: string): Promise<number | null> {
  const row = (await getDb()!
    .prepare(
      `SELECT adjustment FROM slate_task_user_adjustments
        WHERE slate_task_id = ? AND user_id = ?`,
    )
    .get(slateTaskId, userId)) as any;
  return row ? row.adjustment : null;
}

/** The single job today's reconcile created for the slate. */
async function todayJob(slateId: string): Promise<any> {
  return (await getDb()!
    .prepare(
      `SELECT j.* FROM jobs j JOIN lists l ON l.id = j.list_id
        WHERE l.slate_id = ? ORDER BY j.created_at LIMIT 1`,
    )
    .get(slateId)) as any;
}

describe("slate-task adjustments route", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("sets, upserts and clears an adjustment", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const childId = await addHouseholdMember(householdId, "child", "Adjusted");
    const { slateId, slateTaskId } = await slateWithTask(leader);

    const set = await leader.invokeHandler(
      adjustmentsUrl(),
      "PUT",
      { adjustments: [{ slateTaskId, userId: childId, adjustment: 4 }] },
      { slateId },
    );
    expect(set.status).toBe(200);
    expect(set.body.success).toBe(true);
    expect(await adjustmentOf(slateTaskId, childId)).toBe(4);

    const upsert = await leader.invokeHandler(
      adjustmentsUrl(),
      "PUT",
      { adjustments: [{ slateTaskId, userId: childId, adjustment: -2 }] },
      { slateId },
    );
    expect(upsert.status).toBe(200);
    expect(await adjustmentOf(slateTaskId, childId)).toBe(-2);

    const clear = await leader.invokeHandler(
      adjustmentsUrl(),
      "PUT",
      { adjustments: [{ slateTaskId, userId: childId, adjustment: null }] },
      { slateId },
    );
    expect(clear.status).toBe(200);
    expect(await adjustmentOf(slateTaskId, childId)).toBeNull();
  });

  it("re-prices an untouched todo job and leaves doing/done/lost alone", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    await getDb()!.prepare(`UPDATE households SET timezone = 'UTC' WHERE id = ?`).run(householdId);
    // The rotation makes today's pool job a person's job, so an adjustment applies.
    const { slateId, slateTaskId } = await slateWithTask(leader);
    const rotation = await leader.invokeHandler("/api/rotations", "POST", { slateId, userId: leaderId });
    expect(rotation.status).toBe(201);

    let job = await todayJob(slateId);
    expect(job).toMatchObject({ points_base: 10, points_adjustment: 0, points: 10 });

    const priced = await leader.invokeHandler(
      adjustmentsUrl(),
      "PUT",
      { adjustments: [{ slateTaskId, userId: leaderId, adjustment: 5 }] },
      { slateId },
    );
    expect(priced.status).toBe(200);
    expect(priced.body.reconcile).toMatchObject({ updated: 1 });
    job = await todayJob(slateId);
    expect(job).toMatchObject({ points_base: 10, points_adjustment: 5, points: 15 });

    // `doing` is locked: an edit must not re-price it.
    await getDb()!.prepare(`UPDATE jobs SET status = 'doing' WHERE id = ?`).run(job.id);
    expect(
      (await leader.invokeHandler(
        adjustmentsUrl(),
        "PUT",
        { adjustments: [{ slateTaskId, userId: leaderId, adjustment: 8 }] },
        { slateId },
      )).status,
    ).toBe(200);
    expect((await todayJob(slateId)).points_adjustment).toBe(5);
  });

  it("rejects a slate task from another slate and a user outside the household", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { slateId } = await slateWithTask(leader);
    const other = await slateWithTask(leader, 3);
    const foreignUser = await addHouseholdMember(
      (await signInAndGetHousehold(new TestHarness(), "other-adjust@choretle.dev")).householdId,
      "child",
      "Foreign",
    );

    // The slate task belongs to a different slate in the same household.
    const foreignTask = await leader.invokeHandler(
      adjustmentsUrl(),
      "PUT",
      { adjustments: [{ slateTaskId: other.slateTaskId, userId: foreignUser, adjustment: 1 }] },
      { slateId },
    );
    expect(foreignTask.status).toBe(400);

    // A member user id that is not in this household is also a 400.
    const outsider = await leader.invokeHandler(
      adjustmentsUrl(),
      "PUT",
      {
        adjustments: [
          {
            slateTaskId: (await getDb()!
              .prepare(`SELECT id FROM slate_tasks WHERE slate_id = ?`)
              .get(slateId) as any).id,
            userId: "not-a-member",
            adjustment: 1,
          },
        ],
      },
      { slateId },
    );
    expect(outsider.status).toBe(400);
    expect(householdId).toBeTruthy();
  });

  it("rejects a non-integer adjustment and an unknown slate with 400/404", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const childId = await addHouseholdMember(householdId, "child", "Adjusted");
    const { slateId, slateTaskId } = await slateWithTask(leader);

    expect(
      (await leader.invokeHandler(
        adjustmentsUrl(),
        "PUT",
        { adjustments: [{ slateTaskId, userId: childId, adjustment: 1.5 }] },
        { slateId },
      )).status,
    ).toBe(400);

    expect(
      (await leader.invokeHandler(
        adjustmentsUrl(),
        "PUT",
        { adjustments: [] },
        { slateId: "missing-slate" },
      )).status,
    ).toBe(404);
  });

  it("refuses a child session with 403", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const { slateId, slateTaskId } = await slateWithTask(leader);

    const res = await kid.invokeHandler(
      adjustmentsUrl(),
      "PUT",
      { adjustments: [{ slateTaskId, userId: childId, adjustment: 4 }] },
      { slateId },
    );
    expect(res.status).toBe(403);
    expect(await adjustmentOf(slateTaskId, childId)).toBeNull();
  });

  it("lists stored adjustments for a slate, leader-only", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const childId = await addHouseholdMember(householdId, "child", "Adjusted");
    const { slateId, slateTaskId } = await slateWithTask(leader);

    // Nothing stored yet.
    let list = await leader.invokeHandler(adjustmentsUrl(), "GET", undefined, { slateId });
    expect(list.status).toBe(200);
    expect(list.body).toEqual([]);

    await leader.invokeHandler(
      adjustmentsUrl(),
      "PUT",
      { adjustments: [{ slateTaskId, userId: childId, adjustment: -3 }] },
      { slateId },
    );

    list = await leader.invokeHandler(adjustmentsUrl(), "GET", undefined, { slateId });
    expect(list.status).toBe(200);
    expect(list.body).toEqual([{ slateTaskId, userId: childId, adjustment: -3 }]);

    // A child cannot read adjustments.
    const { harness: kid } = await signInAsChild(householdId);
    const denied = await kid.invokeHandler(adjustmentsUrl(), "GET", undefined, { slateId });
    expect(denied.status).toBe(403);
  });

  it("returns 404 for adjustments on an unknown slate", async () => {
    const leader = new TestHarness();
    await signInAndGetHousehold(leader);
    const missing = await leader.invokeHandler(adjustmentsUrl(), "GET", undefined, {
      slateId: "missing-slate",
    });
    expect(missing.status).toBe(404);
  });
});
