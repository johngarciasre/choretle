/**
 * P2a: completion assignment fees and verification fees.
 *
 * Fees are separate ledger rows from the work row: the worker always keeps the
 * score, the assigner is paid for assigning, and a human review decision pays the
 * verifier once per review (approve or reject).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { TestHarness } from "./harness";
import {
  addHouseholdMember,
  createListFixture,
  signInAndGetHousehold,
  signInAsChild,
} from "./fixtures";
import { completeJob } from "@/lib/jobCompletion";

async function signInAs(userId: string): Promise<TestHarness> {
  const row = (await getDb()!.prepare(`SELECT email FROM users WHERE id = ?`).get(userId)) as any;
  const harness = new TestHarness();
  const res = await harness.invokeHandler("/api/auth/signin", "POST", {
    email: row.email,
    password: "test",
  });
  expect(res.status).toBe(200);
  return harness;
}

async function createJob(
  leader: TestHarness,
  householdId: string,
  opts: { points?: number; assignedTo?: string; verify?: boolean } = {},
): Promise<string> {
  const listId = await createListFixture(householdId);
  const created = await leader.invokeHandler("/api/jobs", "POST", {
    listId,
    name: "Fee chore",
    points: opts.points ?? 10,
    assignedTo: opts.assignedTo,
  });
  expect(created.status).toBe(200);
  if (opts.verify) {
    await getDb()!.prepare(`UPDATE jobs SET verify_required = 1 WHERE id = ?`).run(created.body.id);
  }
  return created.body.id;
}

async function pointsOf(userId: string, householdId: string): Promise<number> {
  const row = (await getDb()!
    .prepare(`SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`)
    .get(userId, householdId)) as any;
  return row?.points_total ?? 0;
}

async function ledgerFor(jobId: string): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT * FROM points_ledger WHERE job_id = ? ORDER BY kind`)
    .all(jobId)) as any[];
}

async function pendingReviewId(jobId: string): Promise<string> {
  const row = (await getDb()!
    .prepare(`SELECT id FROM reviews WHERE job_id = ? AND kind = 'completion' AND status = 'pending'`)
    .get(jobId)) as any;
  return row.id;
}

async function submit(harness: TestHarness, jobId: string): Promise<void> {
  expect((await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId })).status).toBe(200);
  expect(
    (await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId })).status,
  ).toBe(200);
}

describe("completion assignment fee", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("pays the assigner separately from the worker", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });

    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect(await pointsOf(childId, householdId)).toBe(10);
    expect(await pointsOf(leaderId, householdId)).toBe(2);
    const rows = await ledgerFor(jobId);
    const work = rows.find((row) => row.kind === "work")!;
    const fee = rows.find((row) => row.kind === "assignment")!;
    expect(work).toMatchObject({ user_id: childId, points: 10 });
    expect(work.previous_transaction_id).toBeNull();
    expect(fee).toMatchObject({
      user_id: leaderId,
      points: 2,
      cycle: 0,
      source: "completion",
    });
    expect(fee.previous_transaction_id).toBe(work.id);
  });

  it("pays a self-assigned completion twice, work and fee", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: userId });

    await leader.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect(await pointsOf(userId, householdId)).toBe(12);
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "assignment")).toHaveLength(1);
  });

  it("pays no assignment fee for rotation work with no human assigner", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await getDb()!.prepare(`UPDATE jobs SET assigned_by = NULL WHERE id = ?`).run(jobId);

    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect(await pointsOf(childId, householdId)).toBe(10);
    expect(await pointsOf(leaderId, householdId)).toBe(0);
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "assignment")).toHaveLength(0);
  });

  it("writes no assignment fee when fees are off", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET fees_enabled = false WHERE household_id = ?`)
      .run(householdId);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });

    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect(await pointsOf(leaderId, householdId)).toBe(0);
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "assignment")).toHaveLength(0);
  });

  it("records a zero fee as a zero row when the work is worth nothing", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 0, assignedTo: childId });

    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect((await ledgerFor(jobId)).filter((row) => row.kind === "assignment")).toMatchObject([
      { points: 0 },
    ]);
  });
});

describe("verification fee", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("pays the approver once, separately from work and assignment", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId, verify: true });
    await submit(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    const approved = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(approved.status).toBe(200);

    expect(await pointsOf(childId, householdId)).toBe(10);
    expect(await pointsOf(leaderId, householdId)).toBe(4); // assignment 2 + verification 2
    const rows = await ledgerFor(jobId);
    expect(rows.filter((row) => row.kind === "work")).toHaveLength(1);
    expect(rows.filter((row) => row.kind === "assignment")).toHaveLength(1);
    expect(rows.find((row) => row.kind === "verification")).toMatchObject({
      user_id: leaderId,
      points: 2,
      review_id: reviewId,
    });

    // A replay is a 409 and cannot pay the fee twice.
    const replay = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(replay.status).toBe(409);
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "verification")).toHaveLength(1);
  });

  it("pays each review on reject, resubmit and approve", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId, verify: true });
    await submit(kid, jobId);

    const firstReviewId = await pendingReviewId(jobId);
    const rejected = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "rejected", notes: "not done" },
      { reviewId: firstReviewId },
    );
    expect(rejected.status).toBe(200);
    expect(await pointsOf(childId, householdId)).toBe(0);
    expect(await pointsOf(leaderId, householdId)).toBe(2);

    const resubmitted = await kid.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "under_review" },
      { jobId },
    );
    expect(resubmitted.status).toBe(200);
    const secondReviewId = await pendingReviewId(jobId);
    expect(secondReviewId).not.toBe(firstReviewId);
    await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId: secondReviewId },
    );

    expect(await pointsOf(childId, householdId)).toBe(10);
    expect(await pointsOf(leaderId, householdId)).toBe(6); // 2 rejection + 2 approval + 2 assignment
    const verification = (await ledgerFor(jobId)).filter((row) => row.kind === "verification");
    expect(verification).toHaveLength(2);
    expect(verification.map((row) => row.review_id).sort()).toEqual([firstReviewId, secondReviewId].sort());
  });

  it("pays no verification fee when fees are off", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET fees_enabled = false WHERE household_id = ?`)
      .run(householdId);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId, verify: true });
    await submit(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    await leader.invokeHandler("/api/reviews/[reviewId]", "PUT", { status: "approved" }, { reviewId });

    expect(await pointsOf(leaderId, householdId)).toBe(0);
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "verification")).toHaveLength(0);
  });

  it("pays no verification fee on system auto-approval", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId, verify: true });
    await submit(kid, jobId);

    await completeJob(jobId, { auto: true });

    expect(await pointsOf(childId, householdId)).toBe(10);
    expect(await pointsOf(leaderId, householdId)).toBe(2); // assignment only
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "verification")).toHaveLength(0);
  });

  it("pays no verification fee on a Send Back through the job route", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId, verify: true });
    await submit(kid, jobId);

    const sentBack = await leader.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "doing" },
      { jobId },
    );
    expect(sentBack.status).toBe(200);
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "verification")).toHaveLength(0);
    expect(await pointsOf(leaderId, householdId)).toBe(0);
  });

  it("pays a requester no fee for withdrawing a pool submission through the job route", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, verify: true });
    await submit(kid, jobId);

    const sentBack = await kid.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "doing" },
      { jobId },
    );
    expect(sentBack.status).toBe(200);
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "verification")).toHaveLength(0);
    expect(await pointsOf(childId, householdId)).toBe(0);
  });

  it("pays no verification fee on a direct done", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });

    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect(await pointsOf(leaderId, householdId)).toBe(2); // assignment only
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "verification")).toHaveLength(0);
  });

  it("pays a helper reviewer to the helper's user id", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const helperId = await addHouseholdMember(householdId, "helper", "Helper");
    const helper = await signInAs(helperId);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId, verify: true });
    await submit(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    const approved = await helper.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(approved.status).toBe(200);

    expect(await pointsOf(helperId, householdId)).toBe(2);
    expect(await pointsOf(leaderId, householdId)).toBe(2); // assignment only
    expect((await ledgerFor(jobId)).find((row) => row.kind === "verification")).toMatchObject({
      user_id: helperId,
      points: 2,
    });
  });

  it("refuses self-approval and pays no verification fee", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: userId, verify: true });
    await submit(leader, jobId);
    const reviewId = await pendingReviewId(jobId);

    const approved = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );

    expect(approved.status).toBe(403);
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "verification")).toHaveLength(0);
  });
});
