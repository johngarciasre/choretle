/**
 * P2 of the ownership-reviews plan: takeover requests.
 *
 * A takeover is a proposal about ownership (§3/O5): creating one moves nothing,
 * a leader decides it through `applyReview`, and the move is a compare-and-set
 * inside the same statement. These cases drive the real route handlers through
 * `TestHarness` and real PGlite, `resetDb` between cases.
 *
 * No test reads the machine clock for a day key. The one place wall-clock time
 * appears is the takeover TTL, which is a duration, not a day.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./harness";
import {
  addHouseholdMember,
  createListFixture,
  signInAndGetHousehold,
} from "./fixtures";
import { hashToken } from "@/lib/session";
import { TAKEOVER_TTL_MS } from "@/lib/review";
import * as reviewModule from "@/lib/review";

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

/** A one-off chore on a fixture list, assigned to `assignee` (or the pool). */
async function createChore(
  leader: TestHarness,
  householdId: string,
  assignee: string | null,
  { points = 5, verifyRequired = 0 }: ChoreOptions = {},
): Promise<string> {
  const listId = await createListFixture(householdId);
  const created = await leader.invokeHandler("/api/jobs", "POST", {
    listId,
    name: "Sweep the porch",
    points,
    ...(assignee ? { assignedTo: assignee } : {}),
  });
  expect(created.status).toBe(200);
  if (verifyRequired) {
    await getDb()!.prepare(`update jobs set verify_required = 1 where id = ?`).run(created.body.id);
  }
  return created.body.id as string;
}

async function requestTakeover(harness: TestHarness, jobId: string) {
  return harness.invokeHandler("/api/jobs/[jobId]/takeover", "POST", undefined, { jobId });
}

async function decide(
  harness: TestHarness,
  reviewId: string,
  status: "approved" | "rejected" | "cancelled",
) {
  return harness.invokeHandler("/api/reviews/[reviewId]", "PUT", { status }, { reviewId });
}

async function reviewRows(jobId: string): Promise<any[]> {
  return (await getDb()
    .prepare(`select * from reviews where job_id = ? order by created_at`)
    .all(jobId)) as any[];
}

/** The single pending takeover row, ignoring any other history on the job. */
async function pendingTakeover(jobId: string): Promise<any> {
  const pending = (await reviewRows(jobId)).filter(
    (row) => row.kind === "takeover" && row.status === "pending",
  );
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

async function setStatus(jobId: string, status: string): Promise<void> {
  await getDb()!.prepare(`update jobs set status = ? where id = ?`).run(status, jobId);
}

/** Give a harness a real PIN session, so the routes see a restricted caller. */
async function giveRestrictedSession(
  harness: TestHarness,
  householdId: string,
  userId: string,
  kind: "kid" | "tablet_adult" = "kid",
): Promise<void> {
  const db = getDb();
  const membership = (await db
    .prepare(`SELECT id FROM memberships WHERE user_id = ? AND household_id = ?`)
    .get(userId, householdId)) as { id: string };
  const token = `token-${randomUUID()}`;
  const now = new Date();
  await db
    .prepare(
      `INSERT INTO sessions (id, kind, membership_id, household_id, mode, token_hash, device_label,
                             created_at, last_seen_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, 'own', ?, 'p2-test', ?, ?, ?, NULL)`,
    )
    .run(
      `sess-${randomUUID()}`,
      kind,
      membership.id,
      householdId,
      hashToken(token),
      now.toISOString(),
      now.toISOString(),
      new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
    );
  harness.getCookieJar().set(kind === "tablet_adult" ? "cs-tablet" : "cs-kid", token);
}

describe("P2: takeover requests", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("answers 401 without a session and 404 for an unknown job", async () => {
    const anonymous = new TestHarness();
    expect((await requestTakeover(anonymous, `job-${randomUUID()}`)).status).toBe(401);

    const leader = new TestHarness();
    await signInAndGetHousehold(leader);
    const missing = await requestTakeover(leader, `job-${randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error).toMatch(/not found/i);
  });

  it("creates one pending takeover naming the asker, both owners and the household", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const bob = await signInAs(bobId);

    const jobId = await createChore(leader, householdId, aliceId);
    const before = Date.now();
    const res = await requestTakeover(bob, jobId);
    expect(res.status).toBe(200);

    expect(res.body).toMatchObject({
      kind: "takeover",
      status: "pending",
      job_id: jobId,
      household_id: householdId,
      requested_by: bobId,
      from_assignee: aliceId,
      to_assignee: bobId,
      decided_at: null,
      decision_source: null,
    });
    const expiresAt = Date.parse(res.body.expires_at);
    expect(expiresAt).toBeGreaterThanOrEqual(before + TAKEOVER_TTL_MS - 5_000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + TAKEOVER_TTL_MS + 5_000);

    // Requesting is not moving (O5).
    expect((await jobRow(jobId)).assigned_to).toBe(aliceId);
    expect(await reviewRows(jobId)).toHaveLength(1);
  });

  it("a leader's approval moves assigned_to and names the leader and the source", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const bob = await signInAs(bobId);

    const jobId = await createChore(leader, householdId, aliceId);
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    const review = await pendingTakeover(jobId);

    const approved = await decide(leader, review.id, "approved");
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe("approved");
    expect(approved.body.decision_source).toBe("leader");
    expect(approved.body.reviewer_id).toBe(leaderId);

    expect((await jobRow(jobId)).assigned_to).toBe(bobId);
    const history = await historyRows(jobId);
    const approvedRow = history.find((row) => row.action === "takeover_approved")!;
    expect(approvedRow.user_id).toBe(leaderId);
    expect(approvedRow.details).toBe("review takeover approved (source: leader)");
  });

  it("a leader who owns the job can approve the takeover (kind-first permission order)", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const bob = await signInAs(bobId);

    // The leader is the current assignee. The completion self-approval rule must
    // not run for a takeover row: P3's owner release depends on this order, and
    // an approver who is also a leader is allowed today anyway.
    const jobId = await createChore(leader, householdId, leaderId);
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    const review = await pendingTakeover(jobId);

    const approved = await decide(leader, review.id, "approved");
    expect(approved.status).toBe(200);
    expect(approved.body.decision_source).toBe("leader");
    expect((await jobRow(jobId)).assigned_to).toBe(bobId);
  });

  it("a leader's rejection moves nothing, decides the row, and allows a new request", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const bob = await signInAs(bobId);

    const jobId = await createChore(leader, householdId, aliceId);
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    const review = await pendingTakeover(jobId);

    const rejected = await decide(leader, review.id, "rejected");
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe("rejected");
    expect(rejected.body.decision_source).toBe("leader");

    expect((await jobRow(jobId)).assigned_to).toBe(aliceId);
    expect((await historyRows(jobId)).find((row) => row.action === "takeover_rejected")).toBeTruthy();

    // The partial unique index only blocks a *pending* duplicate (§11).
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    expect(await pendingTakeover(jobId)).toMatchObject({ status: "pending", requested_by: bobId });
  });

  it("the requester's withdrawal moves nothing and allows a new request", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const bob = await signInAs(bobId);

    const jobId = await createChore(leader, householdId, aliceId);
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    const review = await pendingTakeover(jobId);

    const withdrawn = await bob.invokeHandler(
      "/api/reviews/[reviewId]",
      "DELETE",
      undefined,
      { reviewId: review.id },
    );
    expect(withdrawn.status).toBe(200);

    const row = (await reviewRows(jobId))[0];
    expect(row.status).toBe("cancelled");
    expect(row.decision_source).toBe("requester");
    expect((await jobRow(jobId)).assigned_to).toBe(aliceId);
    expect((await historyRows(jobId)).find((h) => h.action === "takeover_withdrawn")).toBeTruthy();

    expect((await requestTakeover(bob, jobId)).status).toBe(200);
  });

  it("refuses a pool job and leaves it claimable", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const bob = await signInAs(bobId);

    const jobId = await createChore(leader, householdId, null);
    const refused = await requestTakeover(bob, jobId);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/claim it instead/i);
    expect(await reviewRows(jobId)).toHaveLength(0);

    // The normal claim path still works.
    const claimed = await bob.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { claim: true },
      { jobId },
    );
    expect(claimed.status).toBe(200);
    expect((await jobRow(jobId)).assigned_to).toBe(bobId);
  });

  it("refuses the caller's own job with 400", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const alice = await signInAs(aliceId);

    const jobId = await createChore(leader, householdId, aliceId);
    const res = await requestTakeover(alice, jobId);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/already yours/i);
    expect(await reviewRows(jobId)).toHaveLength(0);
  });

  it("refuses a job that is no longer open: under_review, done or lost", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const alice = await signInAs(aliceId);
    const bob = await signInAs(bobId);

    // A genuine submission: doing -> under_review.
    const submitted = await createChore(leader, householdId, aliceId);
    expect((await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId: submitted })).status).toBe(200);
    expect((await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId: submitted })).status).toBe(200);
    expect((await requestTakeover(bob, submitted)).status).toBe(409);

    // Terminal states are refused too; a direct DB write keeps this cheap.
    const done = await createChore(leader, householdId, aliceId);
    await setStatus(done, "done");
    expect((await requestTakeover(bob, done)).status).toBe(409);

    const lost = await createChore(leader, householdId, aliceId);
    await setStatus(lost, "lost");
    expect((await requestTakeover(bob, lost)).status).toBe(409);
  });

  it("refuses a second pending request on the same job", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const carolId = await addHouseholdMember(householdId, "child", "Carol");
    const bob = await signInAs(bobId);
    const carol = await signInAs(carolId);

    const jobId = await createChore(leader, householdId, aliceId);
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    const second = await requestTakeover(carol, jobId);
    expect(second.status).toBe(409);
    expect(second.body.error).toMatch(/already a pending takeover/i);
    expect((await reviewRows(jobId)).filter((row) => row.status === "pending")).toHaveLength(1);
  });

  it("the partial unique index, not the pre-check, is the guard against two pending requests", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const carolId = await addHouseholdMember(householdId, "child", "Carol");
    const bob = await signInAs(bobId);

    const jobId = await createChore(leader, householdId, aliceId);
    expect((await requestTakeover(bob, jobId)).status).toBe(200);

    // The route's read-then-insert is not the guarantee: two requests can both
    // pass the pre-check before either INSERT commits. This runs the route's own
    // INSERT with the pre-check bypassed on purpose. With the partial unique
    // index in place, `ON CONFLICT DO NOTHING` yields no row; without it, a
    // second pending takeover would be created and this test fails.
    const now = new Date().toISOString();
    const duplicate = await getDb()!
      .prepare(
        `INSERT INTO reviews (id, household_id, job_id, kind, requested_by, from_assignee, to_assignee, status, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, 'takeover', ?, ?, ?, 'pending', ?, ?, ?)
         ON CONFLICT DO NOTHING
         RETURNING *`,
      )
      .get(`rev-${randomUUID()}`, householdId, jobId, carolId, aliceId, carolId, now, now, now);
    expect(duplicate).toBeUndefined();
    expect((await reviewRows(jobId)).filter((row) => row.status === "pending")).toHaveLength(1);

    // And the index is why: a plain duplicate insert is a unique violation
    // naming `idx_reviews_pending_kind`, not a silently accepted row.
    await expect(
      getDb()!
        .prepare(
          `INSERT INTO reviews (id, household_id, job_id, kind, requested_by, from_assignee, to_assignee, status, created_at, updated_at)
           VALUES (?, ?, ?, 'takeover', ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(`rev-${randomUUID()}`, householdId, jobId, carolId, aliceId, carolId, now, now),
    ).rejects.toThrow(/idx_reviews_pending_kind/);
  });

  it("does not let a helper approve or reject a takeover of someone else's work", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const helperId = await addHouseholdMember(householdId, "helper", "Helper");
    const bob = await signInAs(bobId);
    const helper = await signInAs(helperId);

    const jobId = await createChore(leader, householdId, aliceId);
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    const review = await pendingTakeover(jobId);

    for (const status of ["approved", "rejected"] as const) {
      const res = await decide(helper, review.id, status);
      expect(res.status, `helper ${status}`).toBe(403);
    }
    expect((await reviewRows(jobId))[0].status).toBe("pending");
    expect((await jobRow(jobId)).assigned_to).toBe(aliceId);
  });

  it("O7 end to end: completing the job cancels the pending takeover and pays once", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const alice = await signInAs(aliceId);
    const bob = await signInAs(bobId);

    const jobId = await createChore(leader, householdId, aliceId, { points: 5 });
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    const review = await pendingTakeover(jobId);

    // The owner finishes the work herself; no pending completion review exists,
    // so her direct `done` is a normal completion.
    const completed = await alice.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "done" },
      { jobId },
    );
    expect(completed.status).toBe(200);

    const takeover = (await reviewRows(jobId)).find((row) => row.id === review.id)!;
    expect(takeover.status).toBe("cancelled");
    expect(takeover.decision_source).toBe("system");
    expect((await historyRows(jobId)).find((h) => h.action === "takeover_withdrawn")).toBeTruthy();

    // A later approval finds nothing pending: 409, and still one payout.
    const late = await decide(leader, review.id, "approved");
    expect(late.status).toBe(409);
    expect((await jobRow(jobId)).assigned_to).toBe(aliceId);
    expect(await pointsOf(aliceId, householdId)).toBe(5);
  });

  it("a restricted session cannot request work it cannot read, but can once the board is shared", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const kidId = await addHouseholdMember(householdId, "child", "Robin");

    const jobId = await createChore(leader, householdId, aliceId);

    // Default scope is 'own': Alice's job is invisible to Robin, so the ask is a
    // 404, exactly like GET.
    const kid = new TestHarness();
    await giveRestrictedSession(kid, householdId, kidId);
    expect((await requestTakeover(kid, jobId)).status).toBe(404);
    expect(await reviewRows(jobId)).toHaveLength(0);

    // A shared board widens the read gate, so the ask is allowed.
    await getDb()!
      .prepare(`UPDATE households SET restricted_board_scope = 'household' WHERE id = ?`)
      .run(householdId);
    expect((await requestTakeover(kid, jobId)).status).toBe(200);
    expect(await pendingTakeover(jobId)).toMatchObject({ requested_by: kidId, to_assignee: kidId });
  });

  it("direct reassignment cancels the pending takeover and writes a reassigned history row", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const carolId = await addHouseholdMember(householdId, "child", "Carol");
    const bob = await signInAs(bobId);

    const jobId = await createChore(leader, householdId, aliceId);
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    const review = await pendingTakeover(jobId);

    const moved = await leader.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { assignedTo: carolId, status: "doing" },
      { jobId },
    );
    expect(moved.status).toBe(200);
    expect(moved.body.job.assignedTo).toBe(carolId);

    const takeover = (await reviewRows(jobId)).find((row) => row.id === review.id)!;
    expect(takeover.status).toBe("cancelled");
    expect(takeover.decision_source).toBe("leader");

    const reassigned = (await historyRows(jobId)).find((row) => row.action === "reassigned")!;
    expect(reassigned.user_id).toBe(leaderId);
    expect(reassigned.details).toContain("Alice");
    expect(reassigned.details).toContain("Carol");
  });

  it("a stale approval after a reassignment expires the row and moves nothing", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const carolId = await addHouseholdMember(householdId, "child", "Carol");
    const bob = await signInAs(bobId);

    const jobId = await createChore(leader, householdId, aliceId);
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    const review = await pendingTakeover(jobId);

    // Somebody moved the job underneath the route, bypassing the cancellation.
    await getDb()!.prepare(`UPDATE jobs SET assigned_to = ? WHERE id = ?`).run(carolId, jobId);

    const approved = await decide(leader, review.id, "approved");
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe("expired");
    expect(approved.body.decision_source).toBe("system");

    expect((await jobRow(jobId)).assigned_to).toBe(carolId);
    const expired = (await historyRows(jobId)).find((row) => row.action === "takeover_expired")!;
    expect(expired).toBeTruthy();
  });

  it("lets a leader cancel a pending takeover without moving work", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const bob = await signInAs(bobId);

    const jobId = await createChore(leader, householdId, aliceId);
    expect((await requestTakeover(bob, jobId)).status).toBe(200);
    const review = await pendingTakeover(jobId);

    const cleared = await leader.invokeHandler(
      "/api/reviews/[reviewId]",
      "DELETE",
      undefined,
      { reviewId: review.id },
    );
    expect(cleared.status).toBe(200);

    const row = (await reviewRows(jobId))[0];
    expect(row.status).toBe("cancelled");
    expect(row.decision_source).toBe("leader");
    expect((await jobRow(jobId)).assigned_to).toBe(aliceId);
  });

  it("Send Back decides the pending completion review as a rejection, once", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const alice = await signInAs(aliceId);

    const jobId = await createChore(leader, householdId, aliceId);
    expect((await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId })).status).toBe(200);
    expect((await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId })).status).toBe(200);
    const completion = (await reviewRows(jobId)).find((row) => row.kind === "completion")!;

    const sentBack = await leader.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "doing" },
      { jobId },
    );
    expect(sentBack.status).toBe(200);
    expect(sentBack.body.job.status).toBe("doing");

    const row = (await reviewRows(jobId)).find((r) => r.id === completion.id)!;
    expect(row.status).toBe("rejected");
    expect(row.decision_source).toBe("leader");

    const history = await historyRows(jobId);
    expect(history.filter((h) => h.action === "review_rejected")).toHaveLength(1);
    expect(history.filter((h) => h.action === "status_under_review_to_doing")).toHaveLength(0);
    expect((await reviewRows(jobId)).filter((r) => r.status === "pending")).toHaveLength(0);

    // A later approval of the rejected row is a 409.
    expect((await decide(leader, completion.id, "approved")).status).toBe(409);
  });

  it("a Send Back that loses the race to an approval cannot resurrect a paid job", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const alice = await signInAs(aliceId);

    const jobId = await createChore(leader, householdId, aliceId, { points: 5 });
    expect((await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId })).status).toBe(200);
    expect((await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId })).status).toBe(200);
    const completion = (await reviewRows(jobId)).find((row) => row.kind === "completion")!;

    // The race, made deterministic: the Send Back reads the job as
    // `under_review` and finds the pending row, but another decision lands
    // first. The spy runs the real approval (done, paid once) and reports the
    // row as already decided, exactly as a losing `applyReview` would.
    const realApplyReview = reviewModule.applyReview;
    const spy = vi
      .spyOn(reviewModule, "applyReview")
      .mockImplementationOnce(async () => {
        await realApplyReview(completion.id, "approved", {
          actorId: leaderId,
          source: "leader",
        });
        return { review: null, applied: false, changedJobId: null };
      });

    try {
      const sentBack = await leader.invokeHandler(
        "/api/jobs/[jobId]",
        "PUT",
        { status: "doing" },
        { jobId },
      );

      // The loser must not write the status it read past the decision. Without
      // the guarded UPDATE it answers 200 and moves the paid, `done` job back
      // to `doing`, where it could be paid a second time.
      expect(sentBack.status).toBe(409);
      expect((await jobRow(jobId)).status).toBe("done");
      expect(await pointsOf(aliceId, householdId)).toBe(5);

      const history = await historyRows(jobId);
      expect(history.filter((row) => row.action === "status_under_review_to_done")).toHaveLength(1);
      expect(history.filter((row) => row.action === "status_under_review_to_doing")).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("a non-author assignee cannot direct-complete under review; a leader can and the row resolves", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const alice = await signInAs(aliceId);

    const jobId = await createChore(leader, householdId, aliceId, { points: 5 });
    expect((await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId })).status).toBe(200);
    expect((await alice.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId })).status).toBe(200);
    const completion = (await reviewRows(jobId)).find((row) => row.kind === "completion")!;

    const denied = await alice.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "done" },
      { jobId },
    );
    expect(denied.status).toBe(403);
    expect(denied.body.error).toMatch(/cannot approve your own work/i);
    expect((await jobRow(jobId)).status).toBe("under_review");
    expect(await pointsOf(aliceId, householdId)).toBe(0);
    expect((await reviewRows(jobId)).find((r) => r.id === completion.id)!.status).toBe("pending");

    // §6 keeps the leader's direct completion.
    const completed = await leader.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "done" },
      { jobId },
    );
    expect(completed.status).toBe(200);
    expect((await jobRow(jobId)).status).toBe("done");
    expect(await pointsOf(aliceId, householdId)).toBe(5);

    const resolved = (await reviewRows(jobId)).find((r) => r.id === completion.id)!;
    expect(resolved.status).toBe("approved");
    expect(resolved.decision_source).toBe("system");
  });
});
