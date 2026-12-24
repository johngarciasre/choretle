/**
 * P5: the review queue contract, the `canApprove` session flag, and the
 * reports completion-rate gate.
 *
 * The queue is where one person looks at another person's proposed change, so
 * its authority is `canApprove` (adult parent/helper), not "is this an adult".
 * These cases drive the real handlers through `TestHarness` and real PGlite.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./harness";
import {
  addHouseholdMember,
  createListFixture,
  signInAndGetHousehold,
} from "./fixtures";
import { hashToken } from "@/lib/session";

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
       VALUES (?, ?, ?, ?, 'own', ?, 'p5-test', ?, ?, ?, NULL)`,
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

async function createChore(
  leader: TestHarness,
  householdId: string,
  assignee: string,
  name = "Sweep the porch",
): Promise<string> {
  const listId = await createListFixture(householdId);
  const created = await leader.invokeHandler("/api/jobs", "POST", {
    listId,
    name,
    points: 5,
    assignedTo: assignee,
  });
  expect(created.status).toBe(200);
  return created.body.id as string;
}

/** Write a review row directly; the queue only reads, so its shapes are enough. */
async function insertReview(overrides: {
  householdId: string;
  jobId: string;
  kind?: "completion" | "takeover";
  status?: string;
  requestedBy?: string | null;
  reviewerId?: string | null;
  decisionSource?: string | null;
  decidedAt?: string | null;
  expiresAt?: string | null;
}): Promise<string> {
  const id = `review-${randomUUID()}`;
  const now = new Date().toISOString();
  await getDb()
    .prepare(
      `insert into reviews (id, job_id, household_id, kind, status, requested_by, reviewer_id,
                            decision_source, decided_at, expires_at, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      overrides.jobId,
      overrides.householdId,
      overrides.kind ?? "completion",
      overrides.status ?? "pending",
      overrides.requestedBy ?? null,
      overrides.reviewerId ?? null,
      overrides.decisionSource ?? null,
      overrides.decidedAt ?? null,
      overrides.expiresAt ?? null,
      now,
      now,
    );
  return id;
}

async function queue(harness: TestHarness, query = "") {
  return harness.invokeHandler(`/api/reviews${query}`, "GET");
}

/** A task, slate-task and completed job, so a report stat is not vacuous. */
async function createCompletedTaskJob(householdId: string, userId: string): Promise<string> {
  const db = getDb();
  const taskId = `task-${randomUUID()}`;
  const slateTaskId = `stask-${randomUUID()}`;
  const listId = await createListFixture(householdId);
  const now = new Date().toISOString();
  await db
    .prepare(
      `insert into tasks (id, household_id, name, points, archtype, is_active, created_at, updated_at)
       values (?, ?, ?, 5, 'job', 1, ?, ?)`,
    )
    .run(taskId, householdId, "Report chore", now, now);
  const slateId = `slate-${randomUUID()}`;
  await db
    .prepare(
      `insert into slates (id, household_id, name, frequency, interval, is_active, created_at, updated_at)
       values (?, ?, 'Report slate', 'weekly', 1, 1, ?, ?)`,
    )
    .run(slateId, householdId, now, now);
  await db
    .prepare(`insert into slate_tasks (id, slate_id, task_id, points_override, "order") values (?, ?, ?, null, 0)`)
    .run(slateTaskId, slateId, taskId);
  const jobId = `job-${randomUUID()}`;
  await db
    .prepare(
      `insert into jobs (id, list_id, slate_task_id, assigned_to, name, points, status,
                         completed_at, created_at, updated_at)
       values (?, ?, ?, ?, 'Report chore', 5, 'done', ?, ?, ?)`,
    )
    .run(jobId, listId, slateTaskId, userId, now, now, now);
  return taskId;
}

// ─── Queue API ──────────────────────────────────────────────────────

describe("P5: GET /api/reviews", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("refuses the queue to kid and tablet PIN sessions", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Kid Reader");
    const tabletParentId = await addHouseholdMember(householdId, "parent", "Tablet Parent");

    const kid = new TestHarness();
    await giveRestrictedSession(kid, householdId, kidId, "kid");
    expect((await queue(kid)).status).toBe(403);

    // A PIN session on a parent membership is still restricted (D26).
    const tablet = new TestHarness();
    await giveRestrictedSession(tablet, householdId, tabletParentId, "tablet_adult");
    expect((await queue(tablet)).status).toBe(403);
  });

  it("lets a helper and a leader read the household queue", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const helperId = await addHouseholdMember(householdId, "helper", "Helper Person");
    const helper = await signInAs(helperId);

    expect((await queue(leader)).status).toBe(200);
    expect((await queue(helper)).status).toBe(200);
  });

  it("returns only expired or cancelled rows for those filters", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    const jobId = await createChore(leader, householdId, userId);

    const pending = await insertReview({ householdId, jobId, status: "pending" });
    const approved = await insertReview({ householdId, jobId, status: "approved" });
    const rejected = await insertReview({ householdId, jobId, status: "rejected" });
    const cancelled = await insertReview({ householdId, jobId, status: "cancelled" });
    const expired = await insertReview({ householdId, jobId, kind: "takeover", status: "expired" });

    const expiredRes = await queue(leader, "?status=expired");
    expect(expiredRes.status).toBe(200);
    expect(expiredRes.body.map((row: any) => row.id)).toEqual([expired]);

    const cancelledRes = await queue(leader, "?status=cancelled");
    expect(cancelledRes.status).toBe(200);
    expect(cancelledRes.body.map((row: any) => row.id)).toEqual([cancelled]);

    // The rest of the constraint is visible, not just the two new words.
    const pendingRes = await queue(leader, "?status=pending");
    expect(pendingRes.body.map((row: any) => row.id)).toEqual([pending]);
    const approvedRes = await queue(leader, "?status=approved");
    expect(approvedRes.body.map((row: any) => row.id)).toEqual([approved]);
    const rejectedRes = await queue(leader, "?status=rejected");
    expect(rejectedRes.body.map((row: any) => row.id)).toEqual([rejected]);
  });

  it("filters by kind", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    const jobId = await createChore(leader, householdId, userId);

    const completion = await insertReview({ householdId, jobId, kind: "completion" });
    const takeover = await insertReview({ householdId, jobId, kind: "takeover" });

    const res = await queue(leader, "?kind=takeover");
    expect(res.status).toBe(200);
    expect(res.body.map((row: any) => row.id)).toEqual([takeover]);
    expect(res.body.map((row: any) => row.id)).not.toContain(completion);
  });

  it("rejects an unknown status or kind", async () => {
    const leader = new TestHarness();
    await signInAndGetHousehold(leader);

    expect((await queue(leader, "?status=maybe")).status).toBe(400);
    expect((await queue(leader, "?kind=swap")).status).toBe(400);
    expect((await queue(leader, "?status=pending&kind=takeover")).status).toBe(200);
  });

  it("names the requester on a pending takeover, in flat camelCase", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const bob = await signInAs(bobId);
    const jobId = await createChore(leader, householdId, aliceId, "Feed the cat");

    const requested = await bob.invokeHandler("/api/jobs/[jobId]/takeover", "POST", undefined, {
      jobId,
    });
    expect(requested.status).toBe(200);

    const res = await queue(leader, "?kind=takeover&status=pending");
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({
      jobId,
      jobName: "Feed the cat",
      jobAssignedTo: aliceId,
      kind: "takeover",
      status: "pending",
      requestedBy: bobId,
      requestedByName: "Bob",
      reviewerId: null,
      reviewerName: null,
    });
    // The old shape nested `review`/`job`; the page expects one flat row.
    expect(res.body[0].review).toBeUndefined();
    expect(res.body[0].requested_by).toBeUndefined();
  });

  it("does not return another household's rows", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    const jobId = await createChore(leader, householdId, userId);
    const mine = await insertReview({ householdId, jobId, status: "pending" });

    const other = new TestHarness();
    const otherInfo = await signInAndGetHousehold(other, "other@choretle.dev");
    const theirs = await insertReview({
      householdId: otherInfo.householdId,
      jobId: `job-${randomUUID()}`,
      status: "pending",
    });

    const res = await queue(leader, "?status=pending");
    expect(res.status).toBe(200);
    expect(res.body.map((row: any) => row.id)).toEqual([mine]);
    expect(res.body.map((row: any) => row.id)).not.toContain(theirs);
  });
});

// ─── Session flag ───────────────────────────────────────────────────

describe("P5: /api/auth/me carries canApprove", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("is true for a helper's adult session and false for kid or tablet PINs", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const helperId = await addHouseholdMember(householdId, "helper", "Helper Person");
    const kidId = await addHouseholdMember(householdId, "child", "Kid Person");
    const tabletParentId = await addHouseholdMember(householdId, "parent", "Tablet Parent");

    const helper = await signInAs(helperId);
    expect((await helper.invokeHandler("/api/auth/me", "GET")).body.canApprove).toBe(true);

    const kid = new TestHarness();
    await giveRestrictedSession(kid, householdId, kidId, "kid");
    expect((await kid.invokeHandler("/api/auth/me", "GET")).body.canApprove).toBe(false);

    // A restricted session never approves, even when the membership is a parent's.
    const tablet = new TestHarness();
    await giveRestrictedSession(tablet, householdId, tabletParentId, "tablet_adult");
    const tabletMe = await tablet.invokeHandler("/api/auth/me", "GET");
    expect(tabletMe.body.canApprove).toBe(false);
  });
});

// ─── Reject note lands in history ──────────────────────────────────

describe("P5: the queue's reject note reaches job history", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("records the leader's note in details and sends the job back to doing", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId, "child", "Kid Submitter");
    const kid = await signInAs(kidId);
    const jobId = await createChore(leader, householdId, kidId);

    expect(
      (await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId })).status,
    ).toBe(200);
    expect(
      (await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId }))
        .status,
    ).toBe(200);
    const row = (await getDb()
      .prepare(`select id from reviews where job_id = ? and status = 'pending'`)
      .get(jobId)) as { id: string };

    const res = await leader.invokeHandler("/api/reviews/[reviewId]", "PUT", {
      status: "rejected",
      notes: "The porch still has leaves on it",
    }, { reviewId: row.id });
    expect(res.status).toBe(200);

    const job = (await getDb().prepare(`select status from jobs where id = ?`).get(jobId)) as {
      status: string;
    };
    expect(job.status).toBe("doing");

    const history = (await getDb()
      .prepare(`select action, details from job_history where job_id = ? order by created_at`)
      .all(jobId)) as { action: string; details: string }[];
    expect(history.at(-1)?.action).toBe("review_rejected");
    expect(history.at(-1)?.details).toContain("The porch still has leaves on it");
  });
});

// ─── Reports gate (§13 P5 mandate) ─────────────────────────────────

/** Every key in a payload that looks like a completion rate, at any depth. */
function rateKeys(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((item, i) => rateKeys(item, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
    ...(/rate|percent|pct/i.test(key) ? [`${path}.${key}`] : []),
    ...rateKeys(child, `${path}.${key}`),
  ]);
}

describe("P5: completion rates are leader-only", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("omits completionRate for a helper but keeps it for a leader", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    const helperId = await addHouseholdMember(householdId, "helper", "Helper Person");
    const helper = await signInAs(helperId);
    const taskId = await createCompletedTaskJob(householdId, userId);

    const day = new Date().toISOString().split("T")[0];
    const path = `/api/reports?type=task_completion&startDate=${day}&endDate=${day}`;

    const helperRes = await helper.invokeHandler(path, "GET");
    expect(helperRes.status).toBe(200);
    const helperStat = helperRes.body.stats.find((s: any) => s.taskId === taskId);
    expect(helperStat).toMatchObject({ totalJobs: 1, completedJobs: 1 });
    expect(helperStat.completionRate).toBeUndefined();
    expect(rateKeys(helperRes.body)).toEqual([]);

    const leaderRes = await leader.invokeHandler(path, "GET");
    expect(leaderRes.status).toBe(200);
    const leaderStat = leaderRes.body.stats.find((s: any) => s.taskId === taskId);
    expect(leaderStat.completionRate).toBe(100);

    // The per-task tab has the same rule: the page renders only a rate the
    // server sent, so the API must omit it for the helper (the page no longer
    // recomputes it from total/done) and send it for the leader.
    const helperTask = await helper.invokeHandler("/api/reports?type=task", "GET");
    expect(helperTask.status).toBe(200);
    expect(helperTask.body.stats.find((s: any) => s.taskId === taskId).completionRate).toBeUndefined();
    expect(rateKeys(helperTask.body)).toEqual([]);

    const leaderTask = await leader.invokeHandler("/api/reports?type=task", "GET");
    expect(leaderTask.status).toBe(200);
    expect(leaderTask.body.stats.find((s: any) => s.taskId === taskId).completionRate).toBe(100);
  });
});
