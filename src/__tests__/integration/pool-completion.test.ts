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
import { addHouseholdMember, signInAndGetHousehold, signInAsChild } from "./fixtures";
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

/** Sign in an already-added member (helper/parent) without creating a household. */
async function signInAsUser(userId: string): Promise<TestHarness> {
  const row = (await getDb()!.prepare(`SELECT email FROM users WHERE id = ?`).get(userId)) as any;
  const harness = new TestHarness();
  const res = await harness.invokeHandler("/api/auth/signin", "POST", {
    email: row.email,
    password: "test",
  });
  expect(res.status).toBe(200);
  return harness;
}

/** Seed the legacy state: unassigned `under_review` plus its pending review. */
async function seedLegacySubmission(
  householdId: string,
  jobId: string,
  requestedBy: string | null,
): Promise<string> {
  const db = getDb()!;
  const now = new Date().toISOString();
  await db.prepare(`UPDATE jobs SET status = 'under_review', assigned_to = NULL, assigned_by = NULL WHERE id = ?`).run(jobId);
  const reviewId = `rev-${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO reviews (id, household_id, job_id, kind, requested_by, status, created_at, updated_at)
       VALUES (?, ?, ?, 'completion', ?, 'pending', ?, ?)`,
    )
    .run(reviewId, householdId, jobId, requestedBy, now, now);
  return reviewId;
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

    // The rejected submission's auto-claim is history: a pool job that the
    // legacy state left unassigned must pay the person who actually finishes it.
    await getDb()!
      .prepare(`UPDATE jobs SET assigned_to = NULL, assigned_by = NULL WHERE id = ?`)
      .run(jobId);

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
    // Seed the legacy state directly: an unassigned `under_review` with no review
    // row, but a history submitter. The route now claims pool work on submit.
    const db = getDb()!;
    const now = new Date().toISOString();
    await db.prepare(`UPDATE jobs SET status = 'under_review', assigned_to = NULL, assigned_by = NULL WHERE id = ?`).run(jobId);
    await db
      .prepare(
        `INSERT INTO job_history (id, job_id, action, details, user_id, created_at)
         VALUES (?, ?, 'status_doing_to_under_review', 'Status changed from doing to under_review', ?, ?)`,
      )
      .run(`jh-${crypto.randomUUID()}`, jobId, childId, now);
    expect(await getDb()!.prepare(`SELECT count(*)::int AS n FROM reviews WHERE job_id = ?`).get(jobId))
      .toMatchObject({ n: 0 });

    // The tick auto-approves submitted work; the history submitter is paid.
    const done = await completeJob(jobId, { auto: true });

    expect(done.firstCompletion).toBe(true);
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
    // Legacy/backfilled state: unassigned `under_review` whose review has no
    // asker and whose history has no submitter. No API path creates this now.
    await seedLegacySubmission(householdId, jobId, null);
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
    await seedLegacySubmission(householdId, jobId, null);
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

    // Legacy pool state for the next taker: unassigned again after the send-back.
    await getDb()!
      .prepare(`UPDATE jobs SET assigned_to = NULL, assigned_by = NULL WHERE id = ?`)
      .run(jobId);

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
    // Legacy unassigned submission: the tick must claim it to the requester.
    await getDb()!
      .prepare(`UPDATE jobs SET assigned_to = NULL, assigned_by = NULL WHERE id = ?`)
      .run(jobId);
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

  it("auto-claims and re-prices an unassigned pool job on submit, then pays the reviewer's fee", async () => {
    const parent = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Pool submit", points: 10 });
    const jobId = created.body.id;
    const { harness: child, childId } = await signInAsChild(householdId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(childId, householdId);

    await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    const submitted = await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });
    expect(submitted.status).toBe(200);

    expect(await jobRow(jobId)).toMatchObject({
      status: "under_review",
      assigned_to: childId,
      assigned_by: childId,
      points_base: 10,
      points_adjustment: 0,
      points_bonus_pct: 20,
      points: 12,
    });
    const review = (await getDb()!
      .prepare(`SELECT requested_by, status FROM reviews WHERE job_id = ? AND kind = 'completion'`)
      .get(jobId)) as any;
    expect(review).toMatchObject({ requested_by: childId, status: "pending" });

    // The child who did the work cannot approve it.
    const self = await child.invokeHandler(
      "/api/reviews/[reviewId]", "PUT", { status: "approved" },
      { reviewId: (await getDb()!.prepare(`SELECT id FROM reviews WHERE job_id = ?`).get(jobId) as any).id },
    );
    expect(self.status).toBe(403);

    const reviewId = (await getDb()!.prepare(`SELECT id FROM reviews WHERE job_id = ?`).get(jobId) as any).id;
    const approved = await parent.invokeHandler(
      "/api/reviews/[reviewId]", "PUT", { status: "approved" }, { reviewId },
    );
    expect(approved.status).toBe(200);

    // Work 12 + self-assignment floor(12 × 25%) = 3 to the child; the leader
    // earns the verification fee floor(12 × 25%) = 3.
    expect(await pointsOf(childId)).toBe(15);
    expect(await pointsOf(leaderId)).toBe(3);
    expect((await jobRow(jobId)).status).toBe("done");
  });

  it("refuses a leader submitting or completing an unassigned pool job without an assignee", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const { childId } = await signInAsChild(householdId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(childId, householdId);

    const submitJob = await parent.invokeHandler("/api/jobs", "POST", { name: "Leader pool submit", points: 10 });
    const submitId = submitJob.body.id;
    await parent.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId: submitId });
    const refusedSubmit = await parent.invokeHandler(
      "/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId: submitId },
    );
    expect(refusedSubmit.status).toBe(409);
    expect(refusedSubmit.body.error).toBe(
      "Choose an assignee before submitting or completing this pool chore.",
    );
    expect((await jobRow(submitId)).status).toBe("doing");

    const doneJob = await parent.invokeHandler("/api/jobs", "POST", { name: "Leader pool done", points: 10 });
    const doneId = doneJob.body.id;
    const refusedDone = await parent.invokeHandler(
      "/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId: doneId },
    );
    expect(refusedDone.status).toBe(409);
    expect((await jobRow(doneId)).status).toBe("todo");

    // Supplying an assignee assigns and re-prices first.
    const submitted = await parent.invokeHandler(
      "/api/jobs/[jobId]", "PUT", { status: "under_review", assignedTo: childId }, { jobId: submitId },
    );
    expect(submitted.status).toBe(200);
    expect(await jobRow(submitId)).toMatchObject({
      status: "under_review",
      assigned_to: childId,
      assigned_by: (await parent.invokeHandler("/api/auth/me", "GET")).body.user.id,
      points_bonus_pct: 20,
      points: 12,
    });

    const completed = await parent.invokeHandler(
      "/api/jobs/[jobId]", "PUT", { status: "done", assignedTo: childId }, { jobId: doneId },
    );
    expect(completed.status).toBe(200);
    expect(await jobRow(doneId)).toMatchObject({
      status: "done",
      assigned_to: childId,
      points_bonus_pct: 20,
      points: 12,
    });
    expect(await pointsOf(childId)).toBe(12); // no completion yet on submitId; work on doneId
  });

  it("auto-claims and re-prices a directly completed pool job, work and self-assignment fee", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Direct pool", points: 10 });
    const jobId = created.body.id;
    const { harness: child, childId } = await signInAsChild(householdId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(childId, householdId);

    const done = await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(done.status).toBe(200);

    expect(await jobRow(jobId)).toMatchObject({
      status: "done",
      assigned_to: childId,
      assigned_by: childId,
      points_base: 10,
      points_bonus_pct: 20,
      points: 12,
    });
    // Work 12 + self-assignment floor(12 × 25%) = 3.
    expect(await pointsOf(childId)).toBe(15);
    const ledger = await ledgerRowsFor(jobId);
    expect(ledger.find((row) => row.kind === "work")).toMatchObject({ points: 12 });
    expect(ledger.find((row) => row.kind === "assignment")).toMatchObject({ points: 3 });
  });

  it("legacy unassigned under_review: requester 403, another leader approves and auto-claims to the requester", async () => {
    const parent = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(parent);
    const helperId = await addHouseholdMember(householdId, "helper", "Helper");
    const helper = await signInAsUser(helperId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_bonus_pct = 20 WHERE user_id = ? AND household_id = ?`)
      .run(helperId, householdId);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Legacy pool", points: 10 });
    const jobId = created.body.id;
    const reviewId = await seedLegacySubmission(householdId, jobId, helperId);

    const self = await helper.invokeHandler(
      "/api/reviews/[reviewId]", "PUT", { status: "approved" }, { reviewId },
    );
    expect(self.status).toBe(403);
    expect((await getDb()!.prepare(`SELECT status FROM reviews WHERE id = ?`).get(reviewId) as any).status)
      .toBe("pending");

    const approved = await parent.invokeHandler(
      "/api/reviews/[reviewId]", "PUT", { status: "approved" }, { reviewId },
    );
    expect(approved.status).toBe(200);

    expect(await jobRow(jobId)).toMatchObject({
      status: "done",
      assigned_to: helperId,
      assigned_by: helperId,
      points: 12,
    });
    // Work 12 + self-assignment fee 3 to the helper. The verification fee is
    // computed from the snapshot at decision time (the seeded legacy row was 10),
    // so the leader earns floor(10 × 25%) = 2.
    expect(await pointsOf(helperId)).toBe(15);
    expect(await pointsOf(leaderId)).toBe(2);
  });

  it("a non-author requester cannot direct-complete a legacy unassigned submission", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const { harness: child, childId } = await signInAsChild(householdId);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Legacy direct", points: 5 });
    const jobId = created.body.id;
    await seedLegacySubmission(householdId, jobId, childId);

    const done = await child.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(done.status).toBe(403);
    expect((await jobRow(jobId)).status).toBe("under_review");
    expect(await pointsOf(childId)).toBe(0);
  });

  it("keeps an unassigned job's points when its pricing context cannot load", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const created = await parent.invokeHandler("/api/jobs", "POST", { name: "Orphan priced", points: 7 });
    const jobId = created.body.id;
    const { childId } = await signInAsChild(householdId);

    // With no list row, `completeJob` cannot load the household/pricing context.
    // The first-assignment fallback must keep the snapshot, not zero it.
    await getDb()!.prepare(`DELETE FROM lists WHERE id = ?`).run(created.body.list_id);

    const result = await completeJob(jobId, { actorId: childId });
    expect(result.firstCompletion).toBe(true);

    expect(await jobRow(jobId)).toMatchObject({
      status: "done",
      assigned_to: childId,
      assigned_by: childId,
      points: 7,
    });
  });
});
