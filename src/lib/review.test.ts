/**
 * P0 of the ownership-reviews plan: `applyReview` is the single writer for a
 * review decision (§5), and `completeJob` resolves the items O7 says it must.
 *
 * Real PGlite, `resetDb` between cases, every row built here — there is no
 * machine-clock day key in this file.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { getDb, resetDb } from "@/db";
import { applyReview, expireTakeovers, TAKEOVER_TTL_MS, takeoverExpiresAt } from "@/lib/review";
import * as reviewModule from "@/lib/review";
import { completeJob } from "@/lib/jobCompletion";

// ─── Fixtures ───────────────────────────────────────────────────────

interface SeedOptions {
  jobStatus?: string;
  assignedTo?: string;
  points?: number;
  reviewedAt?: string | null;
}

interface Seed {
  householdId: string;
  leader: string;
  alice: string;
  bob: string;
  carol: string;
  listId: string;
  jobId: string;
}

async function seedHousehold(opts: SeedOptions = {}): Promise<Seed> {
  const db = getDb()!;
  const householdId = `hh-${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  await db
    .prepare(`INSERT INTO households (id, name, slug, timezone) VALUES (?, 'Test', ?, 'UTC')`)
    .run(householdId, `slug-${crypto.randomUUID()}`);

  const makeUser = async (name: string, role: string): Promise<string> => {
    const id = `user-${crypto.randomUUID()}`;
    await db
      .prepare(`INSERT INTO users (id, email, name) VALUES (?, ?, ?)`)
      .run(id, `${id}@example.test`, name);
    await db
      .prepare(`INSERT INTO memberships (id, household_id, user_id, role) VALUES (?, ?, ?, ?)`)
      .run(`mem-${crypto.randomUUID()}`, householdId, id, role);
    return id;
  };

  const leader = await makeUser("Leader", "parent");
  const alice = await makeUser("Alice", "child");
  const bob = await makeUser("Bob", "child");
  const carol = await makeUser("Carol", "child");

  const listId = `list-${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO lists (id, slate_id, household_id, name, start_date, status, created_at)
       VALUES (?, ?, ?, 'Today', ?, 'active', ?)`,
    )
    .run(listId, `slate-${crypto.randomUUID()}`, householdId, now, now);

  const jobId = `job-${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO jobs (id, list_id, assigned_to, name, points, status, reviewed_at, created_at, updated_at)
       VALUES (?, ?, ?, 'Dishes', ?, ?, ?, ?, ?)`,
    )
    .run(
      jobId,
      listId,
      opts.assignedTo ?? alice,
      opts.points ?? 5,
      opts.jobStatus ?? "under_review",
      opts.reviewedAt ?? null,
      now,
      now,
    );

  return { householdId, leader, alice, bob, carol, listId, jobId };
}

async function addReview(opts: {
  householdId: string;
  jobId: string;
  kind?: "completion" | "takeover";
  requestedBy?: string | null;
  fromAssignee?: string | null;
  toAssignee?: string | null;
  expiresAt?: string | null;
}): Promise<string> {
  const id = `rev-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  await getDb()!
    .prepare(
      `INSERT INTO reviews (id, job_id, household_id, kind, requested_by, from_assignee, to_assignee, expires_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .run(
      id,
      opts.jobId,
      opts.householdId,
      opts.kind ?? "completion",
      opts.requestedBy ?? null,
      opts.fromAssignee ?? null,
      opts.toAssignee ?? null,
      opts.expiresAt ?? null,
      now,
      now,
    );
  return id;
}

async function jobRow(jobId: string): Promise<any> {
  return (await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId)) as any;
}

async function reviewRow(reviewId: string): Promise<any> {
  return (await getDb()!.prepare(`SELECT * FROM reviews WHERE id = ?`).get(reviewId)) as any;
}

async function historyRows(jobId: string): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT action, details, user_id FROM job_history WHERE job_id = ?`)
    .all(jobId)) as any[];
}

async function pointsOf(userId: string, householdId: string): Promise<number> {
  const row = (await getDb()!
    .prepare(`SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`)
    .get(userId, householdId)) as any;
  return row.points_total;
}

// ─── The race guard and the effect table ───────────────────────────

describe("applyReview (single writer, §5)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("refuses a non-pending row and applies no effect", async () => {
    const seed = await seedHousehold();
    const reviewId = await addReview({ householdId: seed.householdId, jobId: seed.jobId });
    await getDb()!.prepare(`UPDATE reviews SET status = 'approved' WHERE id = ?`).run(reviewId);

    const result = await applyReview(reviewId, "approved", { actorId: seed.leader, source: "leader" });

    expect(result.applied).toBe(false);
    expect(result.review).toBeNull();
    expect(result.changedJobId).toBeNull();
    expect((await jobRow(seed.jobId)).status).toBe("under_review");
    expect(await historyRows(seed.jobId)).toEqual([]);
    expect(await pointsOf(seed.alice, seed.householdId)).toBe(0);
  });

  it("completion approve completes the job, pays once and records the decider", async () => {
    const seed = await seedHousehold({ jobStatus: "under_review", points: 5 });
    const reviewId = await addReview({ householdId: seed.householdId, jobId: seed.jobId });

    const result = await applyReview(reviewId, "approved", {
      actorId: seed.leader,
      source: "leader",
    });

    expect(result.applied).toBe(true);
    expect(result.changedJobId).toBe(seed.jobId);
    expect((await jobRow(seed.jobId)).status).toBe("done");
    expect(await pointsOf(seed.alice, seed.householdId)).toBe(5);

    const review = await reviewRow(reviewId);
    expect(review.status).toBe("approved");
    expect(review.decision_source).toBe(seed.leader);
    expect(review.decision_role).toBe("leader");
    expect(review.reviewer_id).toBe(seed.leader);
    expect(review.decided_at).toBeTruthy();

    // Every effect leaves a history row naming the actor and the source, and
    // completion approval is still written by completeJob (one payout path).
    const history = await historyRows(seed.jobId);
    expect(history).toHaveLength(1);
    expect(history[0].user_id).toBe(seed.leader);
    expect(history[0].details).toContain("source: leader");

    // Replaying the decision is a 409-shaped no-op, not a second payout.
    const again = await applyReview(reviewId, "approved", {
      actorId: seed.leader,
      source: "leader",
    });
    expect(again.applied).toBe(false);
    expect(again.changedJobId).toBeNull();
    expect(await pointsOf(seed.alice, seed.householdId)).toBe(5);
  });

  it("derives the helper label from the actor's membership role", async () => {
    const seed = await seedHousehold({ jobStatus: "under_review", points: 5 });
    const helperId = `user-${crypto.randomUUID()}`;
    await getDb()!
      .prepare(`INSERT INTO users (id, email, name) VALUES (?, ?, 'Helper')`)
      .run(helperId, `${helperId}@example.test`);
    await getDb()!
      .prepare(`INSERT INTO memberships (id, household_id, user_id, role) VALUES (?, ?, ?, 'helper')`)
      .run(`mem-${crypto.randomUUID()}`, seed.householdId, helperId);
    const reviewId = await addReview({ householdId: seed.householdId, jobId: seed.jobId });

    const result = await applyReview(reviewId, "approved", {
      actorId: helperId,
      source: "leader",
    });

    expect(result.applied).toBe(true);
    const review = await reviewRow(reviewId);
    expect(review.decision_source).toBe(helperId);
    expect(review.decision_role).toBe("helper");
    expect(review.reviewer_id).toBe(helperId);
  });

  for (const [decision, action] of [
    ["rejected", "review_rejected"],
    ["cancelled", "review_withdrawn"],
  ] as const) {
    it(`completion ${decision} sends the job back to doing with ${action} and pays nothing`, async () => {
      const seed = await seedHousehold({ jobStatus: "under_review", points: 5 });
      const reviewId = await addReview({ householdId: seed.householdId, jobId: seed.jobId });

      const result = await applyReview(reviewId, decision, {
        actorId: seed.leader,
        source: decision === "cancelled" ? "requester" : "leader",
        reason: "not actually done",
      });

      expect(result.applied).toBe(true);
      expect(result.changedJobId).toBe(seed.jobId);

      const job = await jobRow(seed.jobId);
      expect(job.status).toBe("doing");
      expect(job.reviewed_at).toBeNull();
      expect(await pointsOf(seed.alice, seed.householdId)).toBe(0);
      expect((await reviewRow(reviewId)).status).toBe(decision);
      const decided = await reviewRow(reviewId);
      expect(decided.decision_source).toBe(seed.leader);
      expect(decided.decision_role).toBe(decision === "cancelled" ? "requester" : "leader");

      const history = await historyRows(seed.jobId);
      expect(history).toHaveLength(1);
      expect(history[0].action).toBe(action);
      expect(history[0].user_id).toBe(seed.leader);
      expect(history[0].details).toContain("source:");
      expect(history[0].details).toContain("not actually done");
    });
  }

  it("refuses to expire a completion review, before touching anything (O6)", async () => {
    const seed = await seedHousehold();
    const reviewId = await addReview({ householdId: seed.householdId, jobId: seed.jobId });

    await expect(
      applyReview(reviewId, "expired", { actorId: null, source: "system" }),
    ).rejects.toThrow(/completion reviews do not expire/);

    expect((await reviewRow(reviewId)).status).toBe("pending");
    expect(await historyRows(seed.jobId)).toEqual([]);
  });

  it("takeover approve moves assigned_to and names actor and source in history", async () => {
    const seed = await seedHousehold({ jobStatus: "todo", assignedTo: undefined });
    await getDb()!
      .prepare(`UPDATE jobs SET assigned_to = ? WHERE id = ?`)
      .run(seed.alice, seed.jobId);
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: seed.alice,
      toAssignee: seed.bob,
    });

    const result = await applyReview(reviewId, "approved", {
      actorId: seed.leader,
      source: "leader",
    });

    expect(result.applied).toBe(true);
    expect(result.changedJobId).toBe(seed.jobId);
    expect((await jobRow(seed.jobId)).assigned_to).toBe(seed.bob);
    expect((await reviewRow(reviewId)).status).toBe("approved");

    const history = await historyRows(seed.jobId);
    expect(history).toHaveLength(1);
    expect(history[0].action).toBe("takeover_approved");
    // The actor is the column, the source is in the detail — one readable format.
    expect(history[0].user_id).toBe(seed.leader);
    expect(history[0].details).toBe("review takeover approved (source: leader)");
  });

  it("takeover approve is a compare-and-set: a job reassigned meanwhile does not move", async () => {
    const seed = await seedHousehold({ jobStatus: "doing", assignedTo: undefined });
    await getDb()!.prepare(`UPDATE jobs SET assigned_to = ? WHERE id = ?`).run(seed.alice, seed.jobId);
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: seed.alice,
      toAssignee: seed.bob,
    });

    // A leader reassigns the job between request and decision.
    await getDb()!.prepare(`UPDATE jobs SET assigned_to = ? WHERE id = ?`).run(seed.carol, seed.jobId);

    const result = await applyReview(reviewId, "approved", {
      actorId: seed.leader,
      source: "leader",
    });

    expect(result.applied).toBe(true);
    expect(result.changedJobId).toBeNull();
    expect((await jobRow(seed.jobId)).assigned_to).toBe(seed.carol);

    const review = await reviewRow(reviewId);
    expect(review.status).toBe("expired");
    expect(review.decision_source).toBeNull();
    expect(review.decision_role).toBe("system");
    expect(review.reviewer_id).toBeNull();

    const history = await historyRows(seed.jobId);
    expect(history.map((row) => row.action)).toContain("takeover_expired");
    expect(history.find((row) => row.action === "takeover_expired")!.details).toContain(
      "source: system",
    );
  });

  it("takeover approve re-asserts that the job is still open", async () => {
    const seed = await seedHousehold({ jobStatus: "done" });
    await getDb()!.prepare(`UPDATE jobs SET assigned_to = ? WHERE id = ?`).run(seed.alice, seed.jobId);
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: seed.alice,
      toAssignee: seed.bob,
    });

    const result = await applyReview(reviewId, "approved", {
      actorId: seed.leader,
      source: "leader",
    });

    // Closed work is not a handoff: the row resolves, the owner does not move.
    expect(result.applied).toBe(true);
    expect(result.changedJobId).toBeNull();
    expect((await jobRow(seed.jobId)).assigned_to).toBe(seed.alice);
    expect((await reviewRow(reviewId)).status).toBe("expired");
    expect((await historyRows(seed.jobId)).map((row) => row.action)).toContain(
      "takeover_expired",
    );
  });

  it("a takeover row with no from_assignee cannot move a pool job (O9)", async () => {
    const seed = await seedHousehold({ jobStatus: "todo" });
    await getDb()!.prepare(`UPDATE jobs SET assigned_to = NULL WHERE id = ?`).run(seed.jobId);
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: null,
      toAssignee: seed.bob,
    });

    const result = await applyReview(reviewId, "approved", {
      actorId: seed.leader,
      source: "leader",
    });

    // A pool job is claimed, never taken over (O9). Null from_assignee must not
    // match `assigned_to IS NULL` as if it were a named owner.
    expect(result.applied).toBe(true);
    expect(result.changedJobId).toBeNull();
    expect((await jobRow(seed.jobId)).assigned_to).toBeNull();
    expect((await reviewRow(reviewId)).status).toBe("expired");
  });

  it("takeover approve expires the row when the target is no longer a member", async () => {
    const seed = await seedHousehold({ jobStatus: "todo" });
    await getDb()!.prepare(`UPDATE jobs SET assigned_to = ? WHERE id = ?`).run(seed.alice, seed.jobId);
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: seed.alice,
      toAssignee: seed.bob,
    });

    // Bob leaves the household while the request is pending.
    await getDb()!
      .prepare(`DELETE FROM memberships WHERE user_id = ? AND household_id = ?`)
      .run(seed.bob, seed.householdId);

    const result = await applyReview(reviewId, "approved", {
      actorId: seed.leader,
      source: "leader",
    });

    expect(result.applied).toBe(true);
    expect(result.changedJobId).toBeNull();
    expect((await jobRow(seed.jobId)).assigned_to).toBe(seed.alice);
    expect((await reviewRow(reviewId)).status).toBe("expired");
    const history = await historyRows(seed.jobId);
    expect(history.map((row) => row.action)).toContain("takeover_expired");
  });

  it("takeover approve expires the row when to_assignee is NULL", async () => {
    const seed = await seedHousehold({ jobStatus: "todo" });
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: seed.alice,
      toAssignee: null,
    });

    const result = await applyReview(reviewId, "approved", {
      actorId: seed.leader,
      source: "leader",
    });

    // A NULL `to_assignee` fails the membership check, so approving cannot move
    // the job to a nobody: the row resolves as expired and the owner stays put.
    expect(result.applied).toBe(true);
    expect(result.changedJobId).toBeNull();
    expect((await jobRow(seed.jobId)).assigned_to).toBe(seed.alice);

    const review = await reviewRow(reviewId);
    expect(review.status).toBe("expired");
    expect(review.decision_source).toBeNull();
    expect(review.decision_role).toBe("system");

    expect((await historyRows(seed.jobId)).map((row) => row.action)).toContain(
      "takeover_expired",
    );
  });

  for (const [decision, action] of [
    ["rejected", "takeover_rejected"],
    ["cancelled", "takeover_withdrawn"],
    ["expired", "takeover_expired"],
  ] as const) {
    it(`takeover ${decision} moves nothing and writes ${action}`, async () => {
      const seed = await seedHousehold({ jobStatus: "todo" });
      await getDb()!
        .prepare(`UPDATE jobs SET assigned_to = ? WHERE id = ?`)
        .run(seed.alice, seed.jobId);
      const reviewId = await addReview({
        householdId: seed.householdId,
        jobId: seed.jobId,
        kind: "takeover",
        requestedBy: seed.bob,
        fromAssignee: seed.alice,
        toAssignee: seed.bob,
      });

      const result = await applyReview(reviewId, decision, {
        actorId: decision === "expired" ? null : seed.leader,
        source: decision === "expired" ? "system" : decision === "cancelled" ? "requester" : "leader",
      });

      expect(result.applied).toBe(true);
      expect(result.changedJobId).toBeNull();
      expect((await jobRow(seed.jobId)).assigned_to).toBe(seed.alice);
      expect((await reviewRow(reviewId)).status).toBe(decision);

      const history = await historyRows(seed.jobId);
      expect(history).toHaveLength(1);
      expect(history[0].action).toBe(action);
      expect(history[0].details).toBe(
        `review takeover ${decision} (source: ${
          decision === "expired" ? "system" : decision === "cancelled" ? "requester" : "leader"
        })`,
      );
    });
  }
});

// ─── O7: completing a job resolves what is pending on it ───────────

describe("O7: completeJob resolves pending reviews on the job", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("resolves a pending completion and a pending takeover once, and pays once", async () => {
    const seed = await seedHousehold({ jobStatus: "under_review", points: 5 });
    const completionId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "completion",
      requestedBy: seed.alice,
    });
    const takeoverId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: seed.alice,
      toAssignee: seed.bob,
    });

    const first = await completeJob(seed.jobId, seed.alice);
    expect(first.firstCompletion).toBe(true);
    expect(first.pointsAwarded).toBe(5);
    expect(await pointsOf(seed.alice, seed.householdId)).toBe(5);

    // Both rows are resolved, through the one writer.
    const completion = await reviewRow(completionId);
    expect(completion.status).toBe("approved");
    expect(completion.decision_source).toBeNull();
    expect(completion.decision_role).toBe("system");

    const takeover = await reviewRow(takeoverId);
    expect(takeover.status).toBe("cancelled");
    expect(takeover.decision_source).toBeNull();
    expect(takeover.decision_role).toBe("system");

    // One payout history row, and no nested duplicate from the completion
    // approval. `completeJob` owns this row (its semantics are unchanged); the
    // source of the review decision is on the review row itself.
    const history = await historyRows(seed.jobId);
    expect(history.filter((row) => row.action === "status_under_review_to_done")).toHaveLength(1);
    // "Once" (§16.7): exactly one withdrawal row, so a re-entered cleanup that
    // leaves a duplicate behind fails here.
    expect(history.filter((row) => row.action === "takeover_withdrawn")).toHaveLength(1);

    // A second call pays nothing and re-resolves nothing.
    const second = await completeJob(seed.jobId, seed.alice);
    expect(second.firstCompletion).toBe(false);
    expect(second.pointsAwarded).toBe(0);
    expect(await pointsOf(seed.alice, seed.householdId)).toBe(5);
    expect((await reviewRow(completionId)).status).toBe("approved");
    expect((await reviewRow(takeoverId)).status).toBe("cancelled");
  });

  it("resolves the completion row on the auto path, keeping auto_approved history", async () => {
    const seed = await seedHousehold({ jobStatus: "under_review", points: 4 });
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "completion",
      requestedBy: seed.alice,
    });

    const result = await completeJob(seed.jobId, {
      auto: true,
      reason: "Auto-approved (superseded): nobody reviewed this chore in time",
    });

    expect(result.firstCompletion).toBe(true);
    expect(result.pointsAwarded).toBe(4);
    expect(await pointsOf(seed.alice, seed.householdId)).toBe(4);

    const review = await reviewRow(reviewId);
    expect(review.status).toBe("approved");
    expect(review.decision_source).toBeNull();
    expect(review.decision_role).toBe("system");
    expect(review.reviewer_id).toBeNull();

    const history = await historyRows(seed.jobId);
    expect(history.map((row) => row.action)).toEqual(["auto_approved"]);
  });

  it("still pays and records the completion when O7 cleanup fails", async () => {
    const seed = await seedHousehold({ jobStatus: "under_review", points: 5 });
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "completion",
      requestedBy: seed.alice,
    });

    // `completed_at` is the pay-once key and `done` is terminal, so a failure
    // after the status write can never be retried: the cleanup must not be able
    // to strand the payout.
    const spy = vi
      .spyOn(reviewModule, "resolvePendingReviewsForCompletedJob")
      .mockRejectedValueOnce(new Error("cleanup unavailable"));

    const result = await completeJob(seed.jobId, seed.alice);

    expect(result.firstCompletion).toBe(true);
    expect(result.pointsAwarded).toBe(5);
    expect(await pointsOf(seed.alice, seed.householdId)).toBe(5);
    expect((await historyRows(seed.jobId)).map((row) => row.action)).toContain(
      "status_under_review_to_done",
    );

    // The unresolved row is a queue item, not a lost payment; a replay cannot
    // pay twice.
    expect((await reviewRow(reviewId)).status).toBe("pending");
    const again = await completeJob(seed.jobId, seed.alice);
    expect(again.firstCompletion).toBe(false);
    expect(again.pointsAwarded).toBe(0);
    expect(await pointsOf(seed.alice, seed.householdId)).toBe(5);

    spy.mockRestore();
  });
});

describe("takeover TTL (§7, shared with P4)", () => {
  it("is 24 hours and adds it to an explicit instant", () => {
    expect(TAKEOVER_TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(takeoverExpiresAt("2026-12-01T00:00:00.000Z")).toBe("2026-12-02T00:00:00.000Z");
    expect(takeoverExpiresAt(new Date("2026-12-01T12:00:00.000Z"))).toBe(
      "2026-12-02T12:00:00.000Z",
    );
  });
});

describe("expireTakeovers (§8)", () => {
  // A fixed instant, never the machine clock: the sweep takes `now` as a
  // parameter and must be judged against it, not against when the suite ran.
  const NOW = new Date("2026-12-02T12:00:00.000Z");
  const PAST = new Date(NOW.getTime() - 1000).toISOString();
  const FUTURE = new Date(NOW.getTime() + 1000).toISOString();

  beforeEach(async () => {
    await resetDb();
  });

  it("expires a pending takeover whose deadline has passed, through applyReview", async () => {
    const seed = await seedHousehold({ jobStatus: "todo" });
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: seed.alice,
      toAssignee: seed.bob,
      expiresAt: PAST,
    });

    const count = await expireTakeovers(seed.householdId, NOW);

    expect(count).toBe(1);
    const review = await reviewRow(reviewId);
    expect(review.status).toBe("expired");
    expect(review.decision_source).toBeNull();
    expect(review.decision_role).toBe("system");
    expect(review.reviewer_id).toBeNull();
    expect(review.decided_at).toBeTruthy();

    // Expiry moves nothing: this is a refusal, not a handoff (O6).
    const job = await jobRow(seed.jobId);
    expect(job.status).toBe("todo");
    expect(job.assigned_to).toBe(seed.alice);

    // One history row, from `applyReview`'s takeover-expired branch, under the
    // system actor: the same format and the same writer as every other decision.
    const history = await historyRows(seed.jobId);
    expect(history).toHaveLength(1);
    expect(history[0]).toEqual({
      action: "takeover_expired",
      details: "review takeover expired (source: system)",
      user_id: null,
    });
  });

  it("does not expire a request whose deadline is one second in the future", async () => {
    const seed = await seedHousehold({ jobStatus: "todo" });
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: seed.alice,
      toAssignee: seed.bob,
      expiresAt: FUTURE,
    });

    expect(await expireTakeovers(seed.householdId, NOW)).toBe(0);
    expect((await reviewRow(reviewId)).status).toBe("pending");
    expect(await historyRows(seed.jobId)).toEqual([]);
  });

  it("writes exactly one history row across two sweeps; the second returns 0", async () => {
    const seed = await seedHousehold({ jobStatus: "todo" });
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: seed.alice,
      toAssignee: seed.bob,
      expiresAt: PAST,
    });

    expect(await expireTakeovers(seed.householdId, NOW)).toBe(1);
    // The row is already decided, so `applyReview`'s `status = 'pending'` guard
    // reports `applied: false` and nothing is counted or written a second time.
    expect(await expireTakeovers(seed.householdId, NOW)).toBe(0);

    expect((await reviewRow(reviewId)).status).toBe("expired");
    expect(await historyRows(seed.jobId)).toHaveLength(1);
  });

  it("leaves another household's expired request alone", async () => {
    const mine = await seedHousehold({ jobStatus: "todo" });
    const theirs = await seedHousehold({ jobStatus: "todo" });
    await addReview({
      householdId: mine.householdId,
      jobId: mine.jobId,
      kind: "takeover",
      requestedBy: mine.bob,
      fromAssignee: mine.alice,
      toAssignee: mine.bob,
      expiresAt: PAST,
    });
    const theirReview = await addReview({
      householdId: theirs.householdId,
      jobId: theirs.jobId,
      kind: "takeover",
      requestedBy: theirs.bob,
      fromAssignee: theirs.alice,
      toAssignee: theirs.bob,
      expiresAt: PAST,
    });

    expect(await expireTakeovers(mine.householdId, NOW)).toBe(1);
    expect((await reviewRow(theirReview)).status).toBe("pending");
    expect(await historyRows(theirs.jobId)).toEqual([]);
  });

  it("never touches a pending completion review, even with a stale expires_at", async () => {
    const seed = await seedHousehold();
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "completion",
      requestedBy: seed.alice,
      // A completion review has no deadline (O6); a stray one must not make the
      // scan believe it can expire it.
      expiresAt: PAST,
    });

    expect(await expireTakeovers(seed.householdId, NOW)).toBe(0);
    expect((await reviewRow(reviewId)).status).toBe("pending");
    expect(await historyRows(seed.jobId)).toEqual([]);
  });

  it("never expires a takeover that has no deadline at all", async () => {
    const seed = await seedHousehold({ jobStatus: "todo" });
    // A row whose `expires_at` is NULL is not "past due": `NULL <= now` is
    // unknown, never true. Nothing in the sweep may treat a missing deadline as
    // an expired one.
    const reviewId = await addReview({
      householdId: seed.householdId,
      jobId: seed.jobId,
      kind: "takeover",
      requestedBy: seed.bob,
      fromAssignee: seed.alice,
      toAssignee: seed.bob,
    });

    expect(await expireTakeovers(seed.householdId, NOW)).toBe(0);
    expect((await reviewRow(reviewId)).status).toBe("pending");
    expect(await historyRows(seed.jobId)).toEqual([]);
  });
});
