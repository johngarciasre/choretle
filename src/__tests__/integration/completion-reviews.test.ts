/**
 * P1 of the ownership-reviews plan: completion reviews.
 *
 * A submission creates exactly one pending review, a decision goes through
 * `applyReview` and nowhere else, and withdrawal is a transition rather than a
 * delete. Real handlers through `TestHarness`, real PGlite, `resetDb` between
 * cases; no machine-clock day key is read here.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./harness";
import {
  addHouseholdMember,
  createListFixture,
  signInAndGetHousehold,
} from "./fixtures";

// ─── Fixtures ───────────────────────────────────────────────────────

async function signInAs(userId: string): Promise<TestHarness> {
  const row = (await getDb()
    .prepare(`select email from users where id = ?`)
    .get(userId)) as { email: string };
  const harness = new TestHarness();
  const res = await harness.invokeHandler("/api/auth/signin", "POST", {
    email: row.email,
    password: "test",
  });
  expect(res.status).toBe(200);
  return harness;
}

interface ChoreOptions {
  points?: number;
  verifyRequired?: 0 | 1;
}

/** A one-off chore on a fixture list, assigned to `assignee`, in `todo`. */
async function createChore(
  leader: TestHarness,
  householdId: string,
  assignee: string,
  { points = 5, verifyRequired = 0 }: ChoreOptions = {},
): Promise<string> {
  const listId = await createListFixture(householdId);
  const created = await leader.invokeHandler("/api/jobs", "POST", {
    listId,
    name: "Sweep the porch",
    points,
    assignedTo: assignee,
  });
  expect(created.status).toBe(200);
  if (verifyRequired) {
    await getDb()!.prepare(`update jobs set verify_required = 1 where id = ?`).run(created.body.id);
  }
  return created.body.id as string;
}

/** `todo -> doing -> under_review`, the path that creates a completion review. */
async function submitChore(harness: TestHarness, jobId: string): Promise<void> {
  expect(
    (await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId })).status,
  ).toBe(200);
  expect(
    (await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId }))
      .status,
  ).toBe(200);
}

async function reviewRows(jobId: string): Promise<any[]> {
  return (await getDb()
    .prepare(`select * from reviews where job_id = ? order by created_at`)
    .all(jobId)) as any[];
}

async function pendingReviewId(jobId: string): Promise<string> {
  const rows = await reviewRows(jobId);
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe("pending");
  return rows[0].id as string;
}

/** The single pending row, ignoring decided rows from earlier submissions. */
async function pendingReview(jobId: string): Promise<any> {
  const pending = (await reviewRows(jobId)).filter((row) => row.status === "pending");
  expect(pending).toHaveLength(1);
  return pending[0];
}

async function jobRow(jobId: string): Promise<any> {
  return (await getDb()!.prepare(`select * from jobs where id = ?`).get(jobId)) as any;
}

async function pointsOf(userId: string, householdId: string): Promise<number> {
  const row = (await getDb()
    .prepare(`select points_total from memberships where user_id = ? and household_id = ?`)
    .get(userId, householdId)) as any;
  return row.points_total;
}

async function historyRows(jobId: string): Promise<any[]> {
  return (await getDb()
    .prepare(`select action, details, user_id from job_history where job_id = ? order by created_at`)
    .all(jobId)) as any[];
}

describe("P1: completion reviews", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("creates one pending completion review on submit, whether or not verify_required is set", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const plainJob = await createChore(leader, householdId, kidId, { verifyRequired: 0 });
    const verifiedJob = await createChore(leader, householdId, kidId, { verifyRequired: 1 });

    await submitChore(kid, plainJob);
    await submitChore(kid, verifiedJob);

    // The flag is not consulted: a submission is reviewable either way.
    for (const jobId of [plainJob, verifiedJob]) {
      const rows = await reviewRows(jobId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: "completion",
        status: "pending",
        household_id: householdId,
        job_id: jobId,
        requested_by: kidId,
        reviewer_id: null,
        decided_at: null,
        expires_at: null,
      });
    }

    // Submitting is not completing: one row per job, and no points yet.
    expect(await reviewRows(plainJob)).toHaveLength(1);
    expect(await pointsOf(leaderId, householdId)).toBe(0);
  });

  it("a leader's approval completes the job, pays exactly once and records the source", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5, verifyRequired: 1 });
    await submitChore(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    const approved = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe("approved");
    expect(approved.body.decision_source).toBe(leaderId);
    expect(approved.body.decision_role).toBe("leader");
    expect(approved.body.decided_at).toBeTruthy();
    expect(approved.body.reviewer_id).toBe(leaderId);

    const job = await jobRow(jobId);
    expect(job.status).toBe("done");
    expect(job.completed_at).toBeTruthy();
    expect(job.reviewed_at).toBeTruthy();
    expect(await pointsOf(kidId, householdId)).toBe(5);

    const ledger = (await getDb()!
      .prepare(`select * from points_ledger where job_id = ? and kind = 'work'`)
      .all(jobId)) as any[];
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      user_id: kidId,
      points: 5,
      cycle: 0,
      actor_id: leaderId,
      source: "completion",
    });

    // One payout, once: a replay is a 409 and changes no points.
    const replay = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(replay.status).toBe(409);
    expect(await pointsOf(kidId, householdId)).toBe(5);

    const payoutRows = (await historyRows(jobId)).filter((row) =>
      ["status_under_review_to_done", "auto_approved"].includes(row.action),
    );
    expect(payoutRows).toHaveLength(1);
    // §16.10: the single history row names the actor and the source. Approval
    // delegates its history to `completeJob`, so the source only survives if the
    // decision string is passed through as its detail.
    expect(payoutRows[0].user_id).toBe(leaderId);
    expect(payoutRows[0].details).toBe("review completion approved (source: leader)");
  });

  it("a leader's rejection returns the job to doing, pays nothing, leaves reviewed_at alone and keeps the note", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5, verifyRequired: 1 });
    await submitChore(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    const rejected = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "rejected", notes: "Not actually done" },
      { reviewId },
    );
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe("rejected");
    expect(rejected.body.decision_source).toBe(leaderId);
    expect(rejected.body.decision_role).toBe("leader");
    expect(rejected.body.reviewer_id).toBe(leaderId);
    expect(rejected.body.decided_at).toBeTruthy();

    const job = await jobRow(jobId);
    expect(job.status).toBe("doing");
    expect(job.completed_at).toBeNull();
    expect(job.reviewed_at).toBeNull();
    expect(await pointsOf(kidId, householdId)).toBe(0);

    const history = await historyRows(jobId);
    const rejection = history.find((row) => row.action === "review_rejected");
    expect(rejection).toBeTruthy();
    expect(rejection.user_id).toBe(leaderId);
    expect(rejection.details).toBe("review completion rejected (source: leader): Not actually done");
  });

  it("refuses self-approval even when the submitter is a leader", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);

    const jobId = await createChore(leader, householdId, leaderId, { points: 5 });
    await submitChore(leader, jobId);
    const reviewId = await pendingReviewId(jobId);

    const rejected = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(rejected.status).toBe(403);

    expect((await reviewRows(jobId))[0].status).toBe("pending");
    expect((await jobRow(jobId)).status).toBe("under_review");
    expect(await pointsOf(leaderId, householdId)).toBe(0);
  });

  it("lets the requester withdraw: the job returns to doing and a second DELETE is 409", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5, verifyRequired: 1 });
    await submitChore(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    const withdrawn = await kid.invokeHandler(
      "/api/reviews/[reviewId]",
      "DELETE",
      undefined,
      { reviewId },
    );
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body).toEqual({ success: true });

    const rows = await reviewRows(jobId);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("cancelled");
    expect(rows[0].decision_source).toBe(kidId);
    expect(rows[0].decision_role).toBe("requester");
    expect(rows[0].reviewer_id).toBe(kidId);
    expect(rows[0].decided_at).toBeTruthy();
    expect((await jobRow(jobId)).status).toBe("doing");
    expect((await jobRow(jobId)).reviewed_at).toBeNull();
    expect(await pointsOf(kidId, householdId)).toBe(0);
    const withdrawal = (await historyRows(jobId)).find((row) => row.action === "review_withdrawn");
    expect(withdrawal!.user_id).toBe(kidId);

    const again = await kid.invokeHandler("/api/reviews/[reviewId]", "DELETE", undefined, {
      reviewId,
    });
    expect(again.status).toBe(409);
  });

  it("accepts PUT { status: cancelled } from the requester as a withdrawal", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5 });
    await submitChore(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    const cancelled = await kid.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "cancelled" },
      { reviewId },
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("cancelled");
    expect(cancelled.body.decision_source).toBe(kidId);
    expect(cancelled.body.decision_role).toBe("requester");
    expect((await jobRow(jobId)).status).toBe("doing");
    expect(await pointsOf(kidId, householdId)).toBe(0);
  });

  it("starts a fresh review on resubmission after a withdrawal, and approving it pays once (§11)", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5, verifyRequired: 1 });
    await submitChore(kid, jobId);
    const firstReviewId = await pendingReviewId(jobId);

    expect(
      (await kid.invokeHandler("/api/reviews/[reviewId]", "DELETE", undefined, { reviewId: firstReviewId }))
        .status,
    ).toBe(200);
    expect((await jobRow(jobId)).reviewed_at).toBeNull();
    expect(await pointsOf(kidId, householdId)).toBe(0);

    // §11: the index only blocks a *pending* duplicate, so withdrawing and
    // resubmitting is legal and leaves the cancelled row as the record of the
    // first attempt. The job is already back in `doing`, so only the submission
    // transition is repeated.
    expect(
      (
        await kid.invokeHandler(
          "/api/jobs/[jobId]",
          "PUT",
          { status: "under_review" },
          { jobId },
        )
      ).status,
    ).toBe(200);
    const rows = await reviewRows(jobId);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === firstReviewId)!.status).toBe("cancelled");
    const second = await pendingReview(jobId);
    expect(second.requested_by).toBe(kidId);
    expect((await jobRow(jobId)).status).toBe("under_review");

    const approved = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId: second.id },
    );
    expect(approved.status).toBe(200);
    expect(approved.body.decision_source).toBe(leaderId);
    expect(approved.body.decision_role).toBe("leader");
    expect(approved.body.reviewer_id).toBe(leaderId);
    expect((await jobRow(jobId)).status).toBe("done");
    expect((await jobRow(jobId)).reviewed_at).toBeTruthy();
    expect(await pointsOf(kidId, householdId)).toBe(5);
    expect((await reviewRows(jobId)).filter((row) => row.status === "pending")).toHaveLength(0);
  });

  it("records a leader's own withdrawal as the requester, not as a leader clearing a row", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);

    const jobId = await createChore(leader, householdId, leaderId, { points: 5 });
    await submitChore(leader, jobId);
    const reviewId = await pendingReviewId(jobId);

    const withdrawn = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "DELETE",
      undefined,
      { reviewId },
    );
    expect(withdrawn.status).toBe(200);

    const row = (await reviewRows(jobId))[0];
    expect(row.status).toBe("cancelled");
    // O8's entitlement is the requester's; being a leader as well does not turn
    // a withdrawal into a leader clearing somebody else's stuck row.
    expect(row.decision_source).toBe(leaderId);
    expect(row.decision_role).toBe("requester");
    expect((await jobRow(jobId)).status).toBe("doing");
    expect((await historyRows(jobId)).find((h) => h.action === "review_withdrawn")!.details).toBe(
      "review completion cancelled (source: requester)",
    );
  });

  it("refuses a cancel by someone who is neither the requester nor a leader", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const helperId = await addHouseholdMember(householdId, "helper", "Review Helper");
    const kid = await signInAs(kidId);
    const helper = await signInAs(helperId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5 });
    await submitChore(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    const denied = await helper.invokeHandler("/api/reviews/[reviewId]", "DELETE", undefined, {
      reviewId,
    });
    expect(denied.status).toBe(403);
    expect((await reviewRows(jobId))[0].status).toBe("pending");
    expect((await jobRow(jobId)).status).toBe("under_review");
  });

  it("lets a leader clear another person's pending review as a leader cancel", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5 });
    await submitChore(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    const cleared = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "cancelled", notes: "Stuck row" },
      { reviewId },
    );
    expect(cleared.status).toBe(200);
    expect(cleared.body.status).toBe("cancelled");
    expect(cleared.body.decision_source).toBe(leaderId);
    expect(cleared.body.decision_role).toBe("leader");
    expect((await jobRow(jobId)).status).toBe("doing");

    const history = await historyRows(jobId);
    const withdrawal = history.find((row) => row.action === "review_withdrawn")!;
    expect(withdrawal.user_id).toBe(leaderId);
    expect(withdrawal.details).toBe("review completion cancelled (source: leader): Stuck row");
  });

  it("cannot replay a decided review, cannot reach another household's, and refuses an unknown status", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5 });
    await submitChore(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    // Unknown id and a review in another household are both 404.
    const unknown = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId: "rev-does-not-exist" },
    );
    expect(unknown.status).toBe(404);

    const outsider = new TestHarness();
    const other = await signInAndGetHousehold(outsider, "other-household@choretle.dev");
    const otherKidId = await addHouseholdMember(other.householdId, "child", "Other Kid");
    const otherJobId = await createChore(outsider, other.householdId, otherKidId, { points: 1 });
    const otherKid = await signInAs(otherKidId);
    await submitChore(otherKid, otherJobId);
    const foreignReviewId = await pendingReviewId(otherJobId);

    const crossHousehold = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId: foreignReviewId },
    );
    expect(crossHousehold.status).toBe(404);

    // The same rule on the withdrawal verb: absent and foreign are 404.
    expect(
      (
        await leader.invokeHandler("/api/reviews/[reviewId]", "DELETE", undefined, {
          reviewId: "rev-does-not-exist",
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await leader.invokeHandler("/api/reviews/[reviewId]", "DELETE", undefined, {
          reviewId: foreignReviewId,
        })
      ).status,
    ).toBe(404);

    // Only approved/rejected/cancelled are decisions; state names are not.
    for (const status of ["expired", "doing", "nonsense"]) {
      const invalid = await leader.invokeHandler(
        "/api/reviews/[reviewId]",
        "PUT",
        { status },
        { reviewId },
      );
      expect(invalid.status, `status ${status}`).toBe(400);
    }
    expect((await reviewRows(jobId))[0].status).toBe("pending");

    // A kid session cannot decide anything, even their own review.
    const kidApprove = await kid.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(kidApprove.status).toBe(403);

    // Approve once, then the same row cannot be decided again.
    expect(
      (
        await leader.invokeHandler(
          "/api/reviews/[reviewId]",
          "PUT",
          { status: "approved" },
          { reviewId },
        )
      ).status,
    ).toBe(200);
    const replay = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(replay.status).toBe(409);

    // The withdrawal verb must not bypass the decision either: an approved row
    // is not something a later DELETE may turn into a cancel.
    const deleteAfterApprove = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "DELETE",
      undefined,
      { reviewId },
    );
    expect(deleteAfterApprove.status).toBe(409);
    expect(await pointsOf(kidId, householdId)).toBe(5);
  });

  it("no longer accepts a hand-made review: POST /api/reviews is gone", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const jobId = await createChore(leader, householdId, kidId);

    const created = await leader.invokeHandler("/api/reviews", "POST", {
      jobId,
      status: "approved",
    });
    expect(created.status).toBe(405);
    expect(created.body.error).toBe("Method not found");
    expect(await reviewRows(jobId)).toHaveLength(0);
  });

  // ─── Review findings: regression cases ──────────────────────────────

  it("refuses self-approval for a helper too, not only for a leader (§12)", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const helperId = await addHouseholdMember(householdId, "helper", "Review Helper");
    const helper = await signInAs(helperId);

    const jobId = await createChore(leader, householdId, helperId, { points: 5, verifyRequired: 1 });
    await submitChore(helper, jobId);
    const reviewId = await pendingReviewId(jobId);

    const selfApprove = await helper.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(selfApprove.status).toBe(403);

    expect((await reviewRows(jobId))[0].status).toBe("pending");
    expect((await jobRow(jobId)).status).toBe("under_review");
    expect(await pointsOf(helperId, householdId)).toBe(0);
  });

  it("refuses the submitter's rejection of their own work too, not only an approval (§6)", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const helperId = await addHouseholdMember(householdId, "helper", "Review Helper");
    const helper = await signInAs(helperId);

    const jobId = await createChore(leader, householdId, helperId, { points: 5 });
    await submitChore(helper, jobId);
    const reviewId = await pendingReviewId(jobId);

    // §6 applies the assignee check to `approved` *and* `rejected`: sending your
    // own submission back is withdrawal's job (O8), not a review decision.
    const selfReject = await helper.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "rejected" },
      { reviewId },
    );
    expect(selfReject.status).toBe(403);

    expect((await reviewRows(jobId))[0].status).toBe("pending");
    expect((await jobRow(jobId)).status).toBe("under_review");
    expect(await pointsOf(helperId, householdId)).toBe(0);
    expect((await historyRows(jobId)).map((row) => row.action)).not.toContain("review_rejected");
  });

  it("Send Back rejects the pending submission, so a later approval is a 409", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5 });
    await submitChore(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    // P2 (resolved 1 Dec 2026): the job page's "Send Back" is a review decision.
    // It rejects the proposal through `applyReview`, so the job returns to
    // doing with a `review_rejected` history row and no pending row is left.
    expect(
      (await leader.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId })).status,
    ).toBe(200);
    expect((await reviewRows(jobId))[0].status).toBe("rejected");
    expect((await jobRow(jobId)).status).toBe("doing");
    expect((await historyRows(jobId)).map((row) => row.action)).toContain("review_rejected");

    // The decided row must not pay a job that is no longer submitted.
    const staleApprove = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(staleApprove.status).toBe(409);
    expect((await jobRow(jobId)).status).toBe("doing");
    expect(await pointsOf(kidId, householdId)).toBe(0);

    // And it is not a pending row any more, so the withdrawal verb is a 409 too.
    const cleared = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "DELETE",
      undefined,
      { reviewId },
    );
    expect(cleared.status).toBe(409);
    expect((await reviewRows(jobId))[0].status).toBe("rejected");
  });

  it("a resubmission after a Send Back cannot 500 on idx_reviews_pending_kind", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5 });
    await submitChore(kid, jobId);
    await leader.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });

    // Send Back decides the row now (P2), so recreate the shape the guard is
    // for: a pending completion on a `doing` job (a legacy row, or two
    // submissions racing). The direct write is the only way to produce it.
    await getDb()!
      .prepare(`update reviews set status = 'pending' where job_id = ?`)
      .run(jobId);

    // The pending row is still there, so the insert collides with the partial
    // unique index. `ON CONFLICT DO NOTHING` keeps the status change that just
    // succeeded from turning into a 500.
    const resubmit = await kid.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "under_review" },
      { jobId },
    );
    expect(resubmit.status).toBe(200);
    expect((await jobRow(jobId)).status).toBe("under_review");
    expect((await reviewRows(jobId)).filter((row) => row.status === "pending")).toHaveLength(1);
  });

  it("resolves the review when its job was deleted, instead of failing the decision", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const jobId = await createChore(leader, householdId, kidId, { points: 5 });
    await submitChore(kid, jobId);
    const reviewId = await pendingReviewId(jobId);

    // Reviews carry no foreign key (§4); a job can be deleted while its review
    // is pending. `job_history` is RLS-scoped through the job, so writing the
    // withdrawal used to throw and answer 500 after already cancelling the row.
    const deleted = await leader.invokeHandler("/api/jobs", "DELETE", { id: jobId });
    expect(deleted.status).toBe(200);

    // Approving it finds no job and is a 404, not a payout.
    const approveOrphan = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId },
    );
    expect(approveOrphan.status).toBe(404);

    const cleared = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "DELETE",
      undefined,
      { reviewId },
    );
    expect(cleared.status).toBe(200);
    const row = (await getDb()!
      .prepare(`select status, decision_source, decision_role from reviews where id = ?`)
      .get(reviewId)) as any;
    expect(row.status).toBe("cancelled");
    expect(row.decision_source).toBe(leaderId);
    expect(row.decision_role).toBe("leader");
  });

  it("cannot complete or move a job whose review came from another household", async () => {
    const leaderA = new TestHarness();
    const { householdId: householdA } = await signInAndGetHousehold(leaderA, "cross-a@choretle.dev");
    const leaderB = new TestHarness();
    const { householdId: householdB } = await signInAndGetHousehold(leaderB, "cross-b@choretle.dev");
    const kidB = await addHouseholdMember(householdB, "child", "Other Kid");
    const jobB = await createChore(leaderB, householdB, kidB, { points: 5 });

    // A malformed row: household A's review names household B's job. No API
    // path creates one, and the tenant scope must keep it inert if one exists.
    await getDb()!.prepare(`update jobs set status = 'under_review' where id = ?`).run(jobB);
    const now = new Date().toISOString();
    const foreignReviewId = `rev-${crypto.randomUUID()}`;
    await getDb()!
      .prepare(
        `insert into reviews (id, job_id, household_id, kind, requested_by, status, created_at, updated_at)
         values (?, ?, ?, 'completion', ?, 'pending', ?, ?)`,
      )
      .run(foreignReviewId, jobB, householdA, kidB, now, now);

    const approve = await leaderA.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "approved" },
      { reviewId: foreignReviewId },
    );
    expect(approve.status).toBe(404);
    expect((await jobRow(jobB)).status).toBe("under_review");
    expect(await pointsOf(kidB, householdB)).toBe(0);

    // Clearing A's own row must not touch B's job either.
    const cleared = await leaderA.invokeHandler(
      "/api/reviews/[reviewId]",
      "DELETE",
      undefined,
      { reviewId: foreignReviewId },
    );
    expect(cleared.status).toBe(200);
    expect((await jobRow(jobB)).status).toBe("under_review");
    expect(await pointsOf(kidB, householdB)).toBe(0);
  });

  it("reject then approve is 409, and cancel then cancel is 409 (both verbs)", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Review Kid");
    const kid = await signInAs(kidId);

    const rejectedJob = await createChore(leader, householdId, kidId, { points: 5 });
    await submitChore(kid, rejectedJob);
    const rejectedReview = await pendingReviewId(rejectedJob);

    expect(
      (
        await leader.invokeHandler(
          "/api/reviews/[reviewId]",
          "PUT",
          { status: "rejected" },
          { reviewId: rejectedReview },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await leader.invokeHandler(
          "/api/reviews/[reviewId]",
          "PUT",
          { status: "approved" },
          { reviewId: rejectedReview },
        )
      ).status,
    ).toBe(409);
    expect((await jobRow(rejectedJob)).status).toBe("doing");
    expect(await pointsOf(kidId, householdId)).toBe(0);

    const cancelledJob = await createChore(leader, householdId, kidId, { points: 5 });
    await submitChore(kid, cancelledJob);
    const cancelledReview = await pendingReviewId(cancelledJob);

    expect(
      (
        await kid.invokeHandler(
          "/api/reviews/[reviewId]",
          "PUT",
          { status: "cancelled" },
          { reviewId: cancelledReview },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await kid.invokeHandler(
          "/api/reviews/[reviewId]",
          "PUT",
          { status: "cancelled" },
          { reviewId: cancelledReview },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await kid.invokeHandler("/api/reviews/[reviewId]", "DELETE", undefined, {
          reviewId: cancelledReview,
        })
      ).status,
    ).toBe(409);
    expect(await pointsOf(kidId, householdId)).toBe(0);
  });
});
