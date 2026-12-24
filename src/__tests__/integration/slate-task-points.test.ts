/**
 * P1c: slate-task overrides are optional (`null` inherits, `0` is explicit) and
 * the no-FK adjustment table is cleaned up when its slate task or slate goes.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { TestHarness } from "./harness";
import { signInAndGetHousehold } from "./fixtures";

async function createSlateTaskSet(
  harness: TestHarness,
  taskPoints: number[] = [3, 3, 3],
): Promise<{ slateId: string; taskIds: string[] }> {
  const slate = await harness.invokeHandler("/api/slates", "POST", {
    name: "Points slate",
    frequency: "daily",
  });
  expect(slate.status).toBe(201);

  const taskIds: string[] = [];
  for (const [index, points] of taskPoints.entries()) {
    const task = await harness.invokeHandler("/api/tasks", "POST", {
      name: `Task ${index}`,
      points,
    });
    expect(task.status).toBe(200);
    taskIds.push(task.body.id);
  }

  const saved = await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: taskIds },
    { slateId: slate.body.id },
  );
  expect(saved.status).toBe(200);
  return { slateId: slate.body.id, taskIds };
}

async function getSlateTasks(harness: TestHarness, slateId: string) {
  const res = await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "GET",
    undefined,
    { slateId },
  );
  expect(res.status).toBe(200);
  return res.body.tasks as any[];
}

async function slateTaskId(slateId: string, taskId: string): Promise<string> {
  const row = (await getDb()!
    .prepare(`SELECT id FROM slate_tasks WHERE slate_id = ? AND task_id = ?`)
    .get(slateId, taskId)) as any;
  return row.id;
}

async function seedAdjustment(stId: string, userId = "u-adjust"): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO slate_task_user_adjustments (slate_task_id, user_id, adjustment)
       VALUES (?, ?, 5)`,
    )
    .run(stId, userId);
}

describe("slate-task points overrides", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("round-trips null, zero and a number, exposing resolved and raw values", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await createSlateTaskSet(harness);
    const [inheritId, zeroId, fiveId] = taskIds;

    const saved = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      {
        explicitTaskIds: taskIds,
        pointsOverrides: { [inheritId]: null, [zeroId]: 0, [fiveId]: 5 },
      },
      { slateId },
    );
    expect(saved.status).toBe(200);

    const tasks = await getSlateTasks(harness, slateId);
    const byId = new Map(tasks.map((task) => [task.id, task]));
    // Inherit: null raw, task points resolved.
    expect(byId.get(inheritId)).toMatchObject({ points: 3, pointsOverride: null });
    // Explicit zero: zero raw and resolved.
    expect(byId.get(zeroId)).toMatchObject({ points: 0, pointsOverride: 0 });
    expect(byId.get(fiveId)).toMatchObject({ points: 5, pointsOverride: 5 });
    // The editor also needs the slate-task row id to address adjustments.
    expect(byId.get(fiveId)?.slateTaskId).toBe(await slateTaskId(slateId, fiveId));

    const cleared = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: taskIds, pointsOverrides: { [fiveId]: null } },
      { slateId },
    );
    expect(cleared.status).toBe(200);
    expect((await getSlateTasks(harness, slateId)).find((task) => task.id === fiveId))
      .toMatchObject({ points: 3, pointsOverride: null });
  });

  it("preserves overrides across a reorder", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await createSlateTaskSet(harness);
    const [first, second] = taskIds;

    await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: taskIds, pointsOverrides: { [first]: 9, [second]: 0 } },
      { slateId },
    );

    const reordered = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [...taskIds].reverse() },
      { slateId },
    );
    expect(reordered.status).toBe(200);

    const tasks = await getSlateTasks(harness, slateId);
    expect(tasks.map((task) => task.id)).toEqual([...taskIds].reverse());
    expect(tasks.find((task) => task.id === first)).toMatchObject({ pointsOverride: 9 });
    expect(tasks.find((task) => task.id === second)).toMatchObject({ pointsOverride: 0 });
  });

  it("rejects an override for a task that is not explicit", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await createSlateTaskSet(harness);

    const res = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: taskIds, pointsOverrides: { "task-not-here": 5 } },
      { slateId },
    );
    expect(res.status).toBe(400);
  });

  it("removing a slate task deletes its adjustments", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await createSlateTaskSet(harness);
    const stId = await slateTaskId(slateId, taskIds[0]);
    await seedAdjustment(stId);

    const res = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: taskIds.slice(1) },
      { slateId },
    );
    expect(res.status).toBe(200);

    const left = (await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM slate_task_user_adjustments WHERE slate_task_id = ?`)
      .get(stId)) as any;
    expect(left.n).toBe(0);
  });

  it("deleting a slate deletes all of its adjustments", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await createSlateTaskSet(harness);
    const stIds = await Promise.all(taskIds.map((taskId) => slateTaskId(slateId, taskId)));
    for (const stId of stIds) await seedAdjustment(stId);

    const res = await harness.invokeHandler(
      "/api/slates/[slateId]",
      "DELETE",
      undefined,
      { slateId },
    );
    expect(res.status).toBe(200);

    const left = (await getDb()!
      .prepare(
        `SELECT count(*)::int AS n FROM slate_task_user_adjustments
          WHERE slate_task_id IN (${stIds.map(() => "?").join(",")})`,
      )
      .get(...stIds)) as any;
    expect(left.n).toBe(0);
  });
});
