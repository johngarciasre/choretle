/**
 * P0 of the points economy: completing a pool chore must pay the person who
 * did it. Before the fix an unassigned job could reach `done` with
 * `assigned_to IS NULL`, so nobody was paid and the job was terminal.
 *
 * The completion review's requester is the worker who submitted the work, so it
 * is also the person to claim an unassigned job for — including when a leader
 * approves later or the tick auto-approves it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { TestHarness } from "./harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold, signInAsChild } from "./fixtures";
import { completeJob } from "@/lib/jobCompletion";
import * as completionModule from "@/lib/jobCompletion";
import { markLostJobs } from "@/lib/retirement";
import { addDaysToLocalDate, calendarDateOf, startOfLocalDay, todayIn } from "@/lib/schedule";

async function pointsOf(userId: string): Promise<number> {
  const row = await getDb()!.prepare(`SELECT points_total FROM memberships WHERE user_id = ?`).get(userId) as any;
  return row?.points_total ?? 0;
}

async function jobRow(jobId: string): Promise<any> {
  return await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
}

async function historyActions(jobId: string): Promise<string[]> {
  const rows = (await getDb()!
    .prepare(`SELECT action FROM job_history WHERE job_id = ? ORDER BY created_at`)
    .all(jobId)) as any[];
  return rows.map((row) => row.action);
}

async function ledgerRowsFor(jobId: string): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT * FROM points_ledger WHERE job_id = ? ORDER BY created_at`)
    .all(jobId)) as any[];
}

async function ledgerSum(userId: string): Promise<number> {
  const row = (await getDb()!
    .prepare(`SELECT coalesce(sum(points), 0)::int AS n FROM points_ledger WHERE user_id = ?`)
    .get(userId)) as any;
  return row.n;
}

/** The fixture household is America/New_York; anchor on its next Tuesday. */
function nextTuesday(): string {
  let day = addDaysToLocalDate(todayIn("America/New_York"), 2);
  while (calendarDateOf(day).getDay() !== 2) day = addDaysToLocalDate(day, 1);
  return day;
}

const TUE = nextTuesday();
const SAT = addDaysToLocalDate(TUE, 4);

async function useUtcHousehold(householdId: string) {
  await getDb()!.prepare(`UPDATE households SET timezone = 'UTC' WHERE id = ?`).run(householdId);
}

describe("completing a pool chore", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("auto-claims to the completer and pays them once", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Wash the dog", points: 12 });
    expect(created.status).toBe(200);
    const jobId = created.body.id;
    const { harness: child, childId } = await signInAsChild(householdId);

    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    const done = await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect(done.status).toBe(200);
    const row = await jobRow(jobId);
    expect(row.status).toBe("done");
    expect(row.assigned_to).toBe(childId);
    expect(row.assigned_by).toBe(childId);
    expect(row.completed_at).toBeTruthy();
    // Work 12 + the self-assignment fee floor(12 × 25%) = 3.
    expect(await pointsOf(childId)).toBe(15);

    const ledger = await ledgerRowsFor(jobId);
    expect(ledger).toHaveLength(2);
    expect(ledger.find((row) => row.kind === "work")).toMatchObject({
      user_id: childId,
      points: 12,
      cycle: 0,
      actor_id: childId,
      source: "completion",
    });
    expect(ledger.find((row) => row.kind === "assignment")).toMatchObject({
      user_id: childId,
      points: 3,
      cycle: 0,
      source: "completion",
    });
    expect(await ledgerSum(childId)).toBe(await pointsOf(childId));

    // A second completion is a no-op: `done` is terminal and the payout stayed once.
    const again = await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(again.status).toBe(400);
    expect(await pointsOf(childId)).toBe(15);
    expect((await historyActions(jobId)).filter((a) => a === "status_doing_to_done")).toHaveLength(1);
  });

  it("auto-claims when a todo pool chore is completed directly", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Rake leaves", points: 4 });
    const { harness: child, childId } = await signInAsChild(householdId);

    const done = await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId: created.body.id });

    expect(done.status).toBe(200);
    const row = await jobRow(created.body.id);
    expect(row.status).toBe("done");
    expect(row.assigned_to).toBe(childId);
    expect(await pointsOf(childId)).toBe(5); // 4 work + 1 self-assignment fee
    expect(await historyActions(created.body.id)).toContain("status_todo_to_done");
    expect(await historyActions(created.body.id)).not.toContain("claimed");
  });

  it("pays the completer, not a submitter whose review was rejected", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Sweep the porch", points: 7 });
    const jobId = created.body.id;
    const { harness: alice, childId: aliceId } = await signInAsChild(householdId);
    const { harness: bob, childId: bobId } = await signInAsChild(householdId);

    await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });
    const detail = await parent.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId });
    const reviewId = detail.body.pendingReviews[0].id;
    const rejected = await parent.invokeHandler("/api/reviews/[reviewId]", "PUT", { status: "rejected" }, { reviewId });
    expect(rejected.status).toBe(200);
    expect((await jobRow(jobId)).status).toBe("doing");

    // The old submission is history. Bob did the work, so Bob is paid.
    const done = await bob.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect(done.status).toBe(200);
    const row = await jobRow(jobId);
    expect(row.status).toBe("done");
    expect(row.assigned_to).toBe(bobId);
    expect(await pointsOf(bobId)).toBe(8); // 7 work + 1 self-assignment fee
    expect(await pointsOf(aliceId)).toBe(0);
  });

  it("falls back to the history submitter when under_review has no review row", async () => {
    const parent = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Hose the bins", points: 5 });
    const jobId = created.body.id;
    const { harness: child, childId } = await signInAsChild(householdId);

    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    // The legacy collection route moves the status but creates no review row.
    const submitted = await child.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "under_review" });
    expect(submitted.status).toBe(200);
    expect(await getDb()!.prepare(`SELECT count(*)::int AS n FROM reviews WHERE job_id = ?`).get(jobId))
      .toMatchObject({ n: 0 });

    const done = await parent.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "done" });

    expect(done.status).toBe(200);
    const row = await jobRow(jobId);
    expect(row.status).toBe("done");
    expect(row.assigned_to).toBe(childId);
    expect(await pointsOf(childId)).toBe(6); // 5 work + 1 self-assignment fee
    expect(await pointsOf(leaderId)).toBe(0);
  });

  it("refuses when a submitted job has no identifiable requester", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Orphan submission", points: 9 });
    const jobId = created.body.id;
    const { harness: child } = await signInAsChild(householdId);

    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });
    // A legacy/backfilled review with no asker, and no history to fall back on.
    await getDb()!.prepare(`UPDATE reviews SET requested_by = NULL WHERE job_id = ? AND kind = 'completion'`).run(jobId);
    await getDb()!.prepare(`DELETE FROM job_history WHERE job_id = ? AND action = 'status_doing_to_under_review'`).run(jobId);

    const detail = await parent.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId });
    const reviewId = detail.body.pendingReviews[0].id;
    const approved = await parent.invokeHandler("/api/reviews/[reviewId]", "PUT", { status: "approved" }, { reviewId });
    expect(approved.status).toBe(200);

    expect((await jobRow(jobId)).status).toBe("under_review");
    // The completion is refused, but the approve decision still paid its
    // verification fee (9 × 25% = 2) to the reviewer.
    const leaderRow = (await getDb()!
      .prepare(`SELECT points_total FROM memberships WHERE user_id = (SELECT user_id FROM memberships WHERE household_id = ? AND role = 'parent' LIMIT 1)`)
      .get(householdId)) as any;
    expect(leaderRow.points_total).toBe(2);
    const childRow = (await getDb()!
      .prepare(`SELECT points_total FROM memberships WHERE household_id = ? AND role IS NOT NULL AND user_id <> (SELECT user_id FROM memberships WHERE household_id = ? AND role = 'parent' LIMIT 1)`)
      .get(householdId, householdId)) as any;
    expect(childRow.points_total).toBe(0);
  });

  it("recovers a refused submission with a generic send-back", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Stuck submission", points: 9 });
    const jobId = created.body.id;
    const { harness: child } = await signInAsChild(householdId);

    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });
    await getDb()!.prepare(`UPDATE reviews SET requested_by = NULL WHERE job_id = ? AND kind = 'completion'`).run(jobId);
    await getDb()!.prepare(`DELETE FROM job_history WHERE job_id = ? AND action = 'status_doing_to_under_review'`).run(jobId);

    const detail = await parent.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId });
    const reviewId = detail.body.pendingReviews[0].id;
    await parent.invokeHandler("/api/reviews/[reviewId]", "PUT", { status: "approved" }, { reviewId });
    expect((await jobRow(jobId)).status).toBe("under_review");

    // The refusal leaves no pending row; the ordinary send-back must still work.
    const sentBack = await parent.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    expect(sentBack.status).toBe(200);
    expect((await jobRow(jobId)).status).toBe("doing");
  });

  it("pays the requester, never the approver, when a review is approved", async () => {
    const parent = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Mop the floor", points: 9 });
    const jobId = created.body.id;
    const { harness: child, childId } = await signInAsChild(householdId);

    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });

    const detail = await parent.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId });
    const reviewId = detail.body.pendingReviews[0].id;

    const approved = await parent.invokeHandler("/api/reviews/[reviewId]", "PUT", { status: "approved" }, { reviewId });
    expect(approved.status).toBe(200);

    const row = await jobRow(jobId);
    expect(row.status).toBe("done");
    expect(row.assigned_to).toBe(childId);
    // Work 9 + self-assignment floor(9 × 25%) = 2; the approver earns the
    // verification fee, not the work.
    expect(await pointsOf(childId)).toBe(11);
    expect(await pointsOf(leaderId)).toBe(2);
    const ledger = await ledgerRowsFor(jobId);
    expect(ledger).toHaveLength(3);
    expect(ledger.find((row) => row.kind === "work")).toMatchObject({
      user_id: childId,
      points: 9,
      actor_id: leaderId,
      source: "completion",
    });
    expect(ledger.find((row) => row.kind === "assignment")).toMatchObject({
      user_id: childId,
      points: 2,
    });
    expect(ledger.find((row) => row.kind === "verification")).toMatchObject({
      user_id: leaderId,
      points: 2,
      review_id: reviewId,
    });
  });

  it("pays the requester even if a send-back moves the job to doing mid-approval", async () => {
    const parent = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Scrub the sink", points: 8 });
    const jobId = created.body.id;
    const { harness: child, childId } = await signInAsChild(householdId);

    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });
    const detail = await parent.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId });
    const reviewId = detail.body.pendingReviews[0].id;

    // The race, made deterministic: `applyReview` decides the review, then a
    // send-back moves the job to `doing` before `completeJob` runs. The payer
    // must come from the review, not from the job's status at that instant.
    const realComplete = completionModule.completeJob;
    const spy = vi.spyOn(completionModule, "completeJob").mockImplementationOnce(async (id, a, b) => {
      await getDb()!.prepare(`UPDATE jobs SET status = 'doing' WHERE id = ?`).run(id);
      return realComplete(id, a as any, b as any);
    });

    try {
      const approved = await parent.invokeHandler("/api/reviews/[reviewId]", "PUT", { status: "approved" }, { reviewId });
      expect(approved.status).toBe(200);

      const row = await jobRow(jobId);
      expect(row.status).toBe("done");
      expect(row.assigned_to).toBe(childId);
      expect(await pointsOf(childId)).toBe(10); // 8 work + 2 self-assignment
      expect(await pointsOf(leaderId)).toBe(2); // verification fee
    } finally {
      spy.mockRestore();
    }
  });

  it("a collection send-back resolves the review so the next submitter is paid", async () => {
    const parent = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Scour the pan", points: 7 });
    const jobId = created.body.id;
    const { harness: alice, childId: aliceId } = await signInAsChild(householdId);
    const { harness: bob, childId: bobId } = await signInAsChild(householdId);

    await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });

    // Send Back through the legacy collection route must resolve Alice's row.
    const sentBack = await parent.invokeHandler("/api/jobs", "PUT", { id: jobId, status: "doing" });
    expect(sentBack.status).toBe(200);

    const resubmitted = await bob.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });
    expect(resubmitted.status).toBe(200);
    const pending = (await getDb()!
      .prepare(`SELECT requested_by FROM reviews WHERE job_id = ? AND kind = 'completion' AND status = 'pending'`)
      .all(jobId)) as any[];
    expect(pending).toHaveLength(1);
    expect(pending[0].requested_by).toBe(bobId);

    const detail = await parent.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId });
    const reviewId = detail.body.pendingReviews[0].id;
    const approved = await parent.invokeHandler("/api/reviews/[reviewId]", "PUT", { status: "approved" }, { reviewId });
    expect(approved.status).toBe(200);

    const row = await jobRow(jobId);
    expect(row.status).toBe("done");
    expect(row.assigned_to).toBe(bobId);
    expect(await pointsOf(bobId)).toBe(8); // 7 work + 1 self-assignment fee
    expect(await pointsOf(aliceId)).toBe(0);
    // Only the approval through /api/reviews pays a verification fee; the
    // collection Send Back that resolved Alice's row pays none.
    expect(await pointsOf(leaderId)).toBe(1);
  });

  it("pays the requester when the tick auto-approves an unassigned submission", async () => {
    const parent = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(parent);
    await useUtcHousehold(householdId);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Clean the gutter", points: 6 });
    const jobId = created.body.id;
    const { harness: child, childId } = await signInAsChild(householdId);

    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });
    // A one-off whose window closes: the tick is the only actor.
    await getDb()!.prepare(`UPDATE jobs SET created_at = ? WHERE id = ?`).run(`${TUE}T09:00:00.000Z`, jobId);
    await getDb()!
      .prepare(`UPDATE jobs SET due_date = ? WHERE id = ?`)
      .run(startOfLocalDay(TUE, "UTC").toISOString(), jobId);

    expect((await markLostJobs(householdId, SAT)).autoApproved).toBe(1);

    const row = await jobRow(jobId);
    expect(row.status).toBe("done");
    expect(row.assigned_to).toBe(childId);
    expect(await pointsOf(childId)).toBe(7); // 6 work + 1 self-assignment
    expect(await pointsOf(leaderId)).toBe(0); // auto-approval pays no verification fee
  });

  it("records no ledger row when points are disabled, but still completes", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET points_enabled = false WHERE household_id = ?`)
      .run(householdId);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Free chore", points: 5 });
    const jobId = created.body.id;
    const { harness: child, childId } = await signInAsChild(householdId);

    const done = await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect(done.status).toBe(200);
    expect((await jobRow(jobId)).status).toBe("done");
    expect((await jobRow(jobId)).assigned_to).toBe(childId);
    expect(await pointsOf(childId)).toBe(0);
    expect(await ledgerRowsFor(jobId)).toHaveLength(0);
  });

  it("leaves an assigned job's assigned_by untouched on completion", async () => {
    const parent = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(parent);
    const { harness: child, childId } = await signInAsChild(householdId);
    const created = await parent.invokeHandler("/api/jobs", "POST", {
      name: "Already assigned",
      points: 5,
      assignedTo: childId,
    });
    const jobId = created.body.id;
    // Manual create/reassign records the assigner from P1c; simulate that here.
    await getDb()!.prepare(`UPDATE jobs SET assigned_by = ? WHERE id = ?`).run(leaderId, jobId);

    const done = await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect(done.status).toBe(200);
    const row = await jobRow(jobId);
    expect(row.status).toBe("done");
    expect(row.assigned_to).toBe(childId);
    expect(row.assigned_by).toBe(leaderId);
    expect(await pointsOf(childId)).toBe(5);
  });

  it("refuses to complete an unassigned chore that has nobody to pay", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Nobody's chore", points: 3 });
    const jobId = created.body.id;

    const result = await completeJob(jobId, { auto: true });

    expect(result.firstCompletion).toBe(false);
    expect(result.pointsAwarded).toBe(0);
    expect((await jobRow(jobId)).status).toBe("todo");
    const members = (await getDb()!
      .prepare(`SELECT points_total FROM memberships WHERE household_id = ?`)
      .all(householdId)) as any[];
    expect(members.every((m) => m.points_total === 0)).toBe(true);
  });
});
