/**
 * P1c: task points are optional. Blank ("no default") must stay distinct from an
 * explicit zero through POST, PUT and the item GET.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb } from "@/db";
import { TestHarness } from "./harness";
import { signInAndGetHousehold } from "./fixtures";

async function createTask(harness: TestHarness, body: Record<string, unknown>) {
  const res = await harness.invokeHandler("/api/tasks", "POST", body);
  expect(res.status).toBe(200);
  return res.body;
}

async function item(harness: TestHarness, taskId: string) {
  const res = await harness.invokeHandler("/api/tasks/[taskId]", "GET", undefined, { taskId });
  expect(res.status).toBe(200);
  return res.body;
}

describe("optional task points", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("creates blank as NULL, keeps 0 as zero and truncates a number", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const blank = await createTask(harness, { name: "Blank" });
    const nulled = await createTask(harness, { name: "Null", points: null });
    const zero = await createTask(harness, { name: "Zero", points: 0 });
    const seven = await createTask(harness, { name: "Seven", points: 7 });
    const fraction = await createTask(harness, { name: "Fraction", points: 7.9 });

    expect(blank.points).toBeNull();
    expect(nulled.points).toBeNull();
    expect(zero.points).toBe(0);
    expect(seven.points).toBe(7);
    expect(fraction.points).toBe(7);

    const readBlank = await item(harness, blank.id);
    expect(readBlank.points).toBeNull();
    expect((await item(harness, zero.id)).points).toBe(0);
  });

  it("leaves points unchanged when the collection PUT omits them", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const task = await createTask(harness, { name: "Keep me", points: 7 });

    const put = await harness.invokeHandler("/api/tasks", "PUT", { id: task.id, name: "Renamed", archtype: "job" });
    expect(put.status).toBe(200);

    expect(put.body.name).toBe("Renamed");
    expect(put.body.points).toBe(7);
    expect((await item(harness, task.id)).points).toBe(7);
  });

  it("writes NULL and 0 distinctly through the collection PUT", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const task = await createTask(harness, { name: "Change me", points: 7 });

    const cleared = await harness.invokeHandler("/api/tasks", "PUT", { id: task.id, name: "Cleared", archtype: "job", points: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.points).toBeNull();
    expect((await item(harness, task.id)).points).toBeNull();

    const zeroed = await harness.invokeHandler("/api/tasks", "PUT", { id: task.id, name: "Zeroed", archtype: "job", points: 0 });
    expect(zeroed.body.points).toBe(0);
    expect((await item(harness, task.id)).points).toBe(0);

    const refilled = await harness.invokeHandler("/api/tasks", "PUT", { id: task.id, name: "Refilled", archtype: "job", points: 4.8 });
    expect(refilled.body.points).toBe(4);
  });

  it("applies the same rules to the item PUT", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const task = await createTask(harness, { name: "Item", points: 9 });

    const renamed = await harness.invokeHandler("/api/tasks/[taskId]", "PUT", { name: "Item renamed" }, { taskId: task.id });
    expect(renamed.status).toBe(200);
    expect(renamed.body.points).toBe(9);

    const cleared = await harness.invokeHandler("/api/tasks/[taskId]", "PUT", { name: "Item", points: null }, { taskId: task.id });
    expect(cleared.body.points).toBeNull();

    const zeroed = await harness.invokeHandler("/api/tasks/[taskId]", "PUT", { name: "Item", points: 0 }, { taskId: task.id });
    expect(zeroed.body.points).toBe(0);

    const set = await harness.invokeHandler("/api/tasks/[taskId]", "PUT", { name: "Item", points: 6 }, { taskId: task.id });
    expect(set.body.points).toBe(6);
  });
});
