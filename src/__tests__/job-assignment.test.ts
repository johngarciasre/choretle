/**
 * P0 of the points economy: status-changing writes re-assert the status they
 * read, so a job that completed or was retired between the read and the write
 * cannot be reassigned or moved back open.
 *
 * A deterministic route-level interleaving is impractical without a hook between
 * the read and the write, so the guards are tested directly: the SQL predicate
 * is the contract the routes rely on.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold, addHouseholdMember } from "./integration/fixtures";
import { advanceJobStatus, reassignJob } from "@/lib/jobAssignment";

async function finishedJob(harness: TestHarness, householdId: string, userId: string): Promise<string> {
  const created = await harness.invokeHandler("/api/jobs", "POST", {
    name: "Finished chore", points: 5, assignedTo: userId,
  });
  expect(created.status).toBe(200);
  const done = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId: created.body.id });
  expect(done.status).toBe(200);
  return created.body.id;
}

async function jobRow(jobId: string): Promise<any> {
  return await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
}

describe("guarded job writes", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("reassignJob refuses when the job is no longer in the expected status", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const otherId = await addHouseholdMember(householdId, "child", "Other");
    const jobId = await finishedJob(harness, householdId, userId);

    expect(await reassignJob(getDb(), jobId, otherId, "todo")).toBe(false);
    expect((await jobRow(jobId)).assigned_to).toBe(userId);
  });

  it("advanceJobStatus refuses when the job is no longer in the expected status", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const jobId = await finishedJob(harness, householdId, userId);

    expect(await advanceJobStatus(getDb(), jobId, "todo", "doing")).toBe(false);
    expect((await jobRow(jobId)).status).toBe("done");
  });

  it("advanceJobStatus refuses to write a terminal status", async () => {
    const harness = new TestHarness();
    const { userId } = await signInAndGetHousehold(harness);
    const created = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Todo chore", points: 5, assignedTo: userId,
    });
    const jobId = created.body.id;

    expect(await advanceJobStatus(getDb(), jobId, "todo", "done")).toBe(false);
    expect((await jobRow(jobId)).status).toBe("todo");
  });

  it("reassignJob refuses a terminal expected status", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const otherId = await addHouseholdMember(householdId, "child", "Other");
    const jobId = await finishedJob(harness, householdId, userId);

    expect(await reassignJob(getDb(), jobId, otherId, "done")).toBe(false);
    expect((await jobRow(jobId)).assigned_to).toBe(userId);
  });
});
