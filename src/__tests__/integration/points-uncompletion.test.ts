/**
 * P3: leader un-completion — cycles, reversals, automatic penalties, Waive/MRU.
 *
 * Un-completion is the one path that moves `done -> doing`. It always reverses
 * the cycle's work, assignment and (approval) verification rows, and may add a
 * worker/verifier penalty on top. A re-completion is a new cycle and pays new
 * rows; the old cycle's rows stay historical.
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
    name: "Un-completion chore",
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

async function jobRow(jobId: string): Promise<any> {
  return await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
}

async function ledgerFor(jobId: string): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT * FROM points_ledger WHERE job_id = ? ORDER BY cycle, kind, created_at, id`)
    .all(jobId)) as any[];
}

async function pendingReviewId(jobId: string): Promise<string> {
  const row = (await getDb()!
    .prepare(`SELECT id FROM reviews WHERE job_id = ? AND kind = 'completion' AND status = 'pending'`)
    .get(jobId)) as any;
  return row.id;
}

async function submit(harness: TestHarness, jobId: string): Promise<void> {
  // Un-completion (and a send-back) leaves the job `doing`, and a re-submission
  // starts from there: only a `todo` job needs the "start work" transition.
  if ((await jobRow(jobId)).status === "todo") {
    expect(
      (await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId }))
        .status,
    ).toBe(200);
  }
  expect(
    (await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId }))
      .status,
  ).toBe(200);
}

async function approve(verifier: TestHarness, jobId: string): Promise<string> {
  const reviewId = await pendingReviewId(jobId);
  const res = await verifier.invokeHandler(
    "/api/reviews/[reviewId]",
    "PUT",
    { status: "approved" },
    { reviewId },
  );
  expect(res.status).toBe(200);
  return reviewId;
}

function uncomplete(
  harness: TestHarness,
  jobId: string,
  body: Record<string, unknown> = {},
) {
  return harness.invokeHandler(
    "/api/jobs/[jobId]/uncomplete",
    "POST",
    body,
    { jobId },
  );
}

async function assertLedgerParity(householdId: string): Promise<void> {
  const rows = (await getDb()!
    .prepare(
      `SELECT m.user_id, m.points_total,
              coalesce(sum(pl.points), 0)::int AS ledger_sum
         FROM memberships m
         LEFT JOIN points_ledger pl
           ON pl.user_id = m.user_id AND pl.household_id = m.household_id
        WHERE m.household_id = ?
        GROUP BY m.user_id, m.points_total`,
    )
    .all(householdId)) as any[];
  for (const row of rows) {
    expect(row.ledger_sum).toBe(row.points_total);
  }
}

/** A verified completion: worker C, assigner L, verifier V. Returns the ids. */
async function completedVerifiedJob() {
  const leader = new TestHarness();
  const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
  const verifierId = await addHouseholdMember(householdId, "helper", "Verifier");
  const verifier = await signInAs(verifierId);
  const { harness: kid, childId } = await signInAsChild(householdId);
  const jobId = await createJob(leader, householdId, {
    points: 10,
    assignedTo: childId,
    verify: true,
  });
  await submit(kid, jobId);
  const reviewId = await approve(verifier, jobId);
  return { leader, leaderId, verifier, verifierId, kid, childId, householdId, jobId, reviewId };
}

describe("P3 un-completion", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("reverses the cycle, clears review state and applies penalties", async () => {
    const { leader, leaderId, verifierId, childId, householdId, jobId, reviewId } =
      await completedVerifiedJob();

    const res = await uncomplete(leader, jobId, {
      reason: "marked done by mistake",
      waivePenalty: false,
    });
    expect(res.status).toBe(200);

    expect(await jobRow(jobId)).toMatchObject({
      status: "doing",
      completed_at: null,
      reviewed_at: null,
      completion_cycle: 1,
    });

    const rows = await ledgerFor(jobId);
    expect(rows.find((r) => r.kind === "work_reversal")).toMatchObject({
      user_id: childId,
      points: -10,
      cycle: 0,
      source: "uncompletion",
    });
    expect(rows.find((r) => r.kind === "assignment_reversal")).toMatchObject({
      user_id: leaderId,
      points: -2,
      cycle: 0,
      source: "uncompletion",
    });
    expect(rows.find((r) => r.kind === "verification_reversal")).toMatchObject({
      user_id: verifierId,
      points: -2,
      cycle: 0,
      review_id: reviewId,
      source: "uncompletion",
    });
    expect(rows.find((r) => r.kind === "uncompletion_worker_penalty")).toMatchObject({
      user_id: childId,
      points: -3, // ceil(10 × 25%)
      cycle: 0,
      source: "uncompletion",
    });
    expect(rows.find((r) => r.kind === "uncompletion_verifier_penalty")).toMatchObject({
      user_id: verifierId,
      points: -2,
      cycle: 0,
      review_id: reviewId,
      source: "uncompletion",
    });

    // Transaction links: each reversal points at the row it reverses, and each
    // penalty points at the paid row that justified it.
    const work = rows.find((r) => r.kind === "work" && r.cycle === 0)!;
    const assignment = rows.find((r) => r.kind === "assignment" && r.cycle === 0)!;
    const verification = rows.find((r) => r.kind === "verification" && r.cycle === 0)!;
    const workRev = rows.find((r) => r.kind === "work_reversal")!;
    const assignmentRev = rows.find((r) => r.kind === "assignment_reversal")!;
    const verificationRev = rows.find((r) => r.kind === "verification_reversal")!;
    const workerPenalty = rows.find((r) => r.kind === "uncompletion_worker_penalty")!;
    const verifierPenalty = rows.find((r) => r.kind === "uncompletion_verifier_penalty")!;
    expect(work.previous_transaction_id).toBeNull();
    expect(assignment.previous_transaction_id).toBe(work.id);
    expect(verification.previous_transaction_id).toBeNull();
    expect(workRev.previous_transaction_id).toBe(work.id);
    expect(assignmentRev.previous_transaction_id).toBe(assignment.id);
    expect(verificationRev.previous_transaction_id).toBe(verification.id);
    expect(workerPenalty.previous_transaction_id).toBe(work.id);
    expect(verifierPenalty.previous_transaction_id).toBe(verification.id);

    // Worker 10 - 10 - 3; assigner 2 - 2; verifier 2 - 2 - 2.
    expect(await pointsOf(childId, householdId)).toBe(-3);
    expect(await pointsOf(leaderId, householdId)).toBe(0);
    expect(await pointsOf(verifierId, householdId)).toBe(-2);
    await assertLedgerParity(householdId);

    const history = (await getDb()!
      .prepare(`SELECT action, details, user_id FROM job_history WHERE job_id = ? AND action = 'uncompleted'`)
      .get(jobId)) as any;
    expect(history).toMatchObject({ action: "uncompleted", user_id: leaderId });
    expect(history.details).toContain("marked done by mistake");
    expect(history.details).toContain("penalties applied");
  });

  it("applies the worker penalty but not the verifier penalty when penalties_enabled is off", async () => {
    const { leader, leaderId, verifierId, childId, householdId, jobId, reviewId } =
      await completedVerifiedJob();
    await getDb()!
      .prepare(
        `UPDATE household_points_settings SET penalties_enabled = false WHERE household_id = ?`,
      )
      .run(householdId);

    const res = await uncomplete(leader, jobId, {
      reason: "verifier penalty disabled",
      waivePenalty: false,
    });
    expect(res.status).toBe(200);

    const rows = await ledgerFor(jobId);
    // Reversals are unconditional.
    expect(rows.find((r) => r.kind === "work_reversal")).toMatchObject({
      user_id: childId,
      points: -10,
    });
    expect(rows.find((r) => r.kind === "assignment_reversal")).toMatchObject({
      user_id: leaderId,
      points: -2,
    });
    expect(rows.find((r) => r.kind === "verification_reversal")).toMatchObject({
      user_id: verifierId,
      points: -2,
      review_id: reviewId,
    });
    // The worker penalty is not gated by `penalties_enabled`, the verifier one is.
    expect(rows.find((r) => r.kind === "uncompletion_worker_penalty")).toMatchObject({
      user_id: childId,
      points: -3,
    });
    expect(rows.filter((r) => r.kind === "uncompletion_verifier_penalty")).toHaveLength(0);

    // The verifier is back to the balance they had before their fee.
    expect(await pointsOf(verifierId, householdId)).toBe(0);
    expect(await pointsOf(childId, householdId)).toBe(-3);
    expect(await pointsOf(leaderId, householdId)).toBe(0);
    await assertLedgerParity(householdId);
  });

  it("waivePenalty still reverses but adds no penalty rows and sets MRU to 1", async () => {
    const { leader, leaderId, verifierId, childId, householdId, jobId } =
      await completedVerifiedJob();

    const res = await uncomplete(leader, jobId, {
      reason: "waived",
      waivePenalty: true,
    });
    expect(res.status).toBe(200);

    const rows = await ledgerFor(jobId);
    expect(rows.filter((r) => r.kind === "work_reversal")).toHaveLength(1);
    expect(rows.filter((r) => r.kind === "assignment_reversal")).toHaveLength(1);
    expect(rows.filter((r) => r.kind === "verification_reversal")).toHaveLength(1);
    expect(rows.filter((r) => r.kind === "uncompletion_worker_penalty")).toHaveLength(0);
    expect(rows.filter((r) => r.kind === "uncompletion_verifier_penalty")).toHaveLength(0);

    expect(await pointsOf(childId, householdId)).toBe(0);
    expect(await pointsOf(leaderId, householdId)).toBe(0);
    expect(await pointsOf(verifierId, householdId)).toBe(0);

    const mru = (await getDb()!
      .prepare(`SELECT last_waive_uncompletion_penalty FROM memberships WHERE user_id = ? AND household_id = ?`)
      .get(leaderId, householdId)) as any;
    expect(mru.last_waive_uncompletion_penalty).toBe(1);

    const history = (await getDb()!
      .prepare(`SELECT details FROM job_history WHERE job_id = ? AND action = 'uncompleted'`)
      .get(jobId)) as any;
    expect(history.details).toContain("penalties waived");
  });

  it("starts MRU at 0 and leaves it untouched on a refused un-completion", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    const mruOf = async () =>
      ((await getDb()!
        .prepare(`SELECT last_waive_uncompletion_penalty FROM memberships WHERE user_id = ? AND household_id = ?`)
        .get(leaderId, householdId)) as any).last_waive_uncompletion_penalty;
    expect(await mruOf()).toBe(0);

    // A missing reason is a 400 and must not update the MRU.
    expect((await uncomplete(leader, jobId, { waivePenalty: true })).status).toBe(400);
    expect(await mruOf()).toBe(0);

    // A successful un-completion with the default (false) keeps it at 0.
    expect((await uncomplete(leader, jobId, { reason: "undo" })).status).toBe(200);
    expect(await mruOf()).toBe(0);

    // A second attempt on the now-`doing` job is a 409 with no MRU write.
    expect(
      (await uncomplete(leader, jobId, { reason: "again", waivePenalty: true })).status,
    ).toBe(409);
    expect(await mruOf()).toBe(0);
  });

  it("reverses work and assignment only on a direct-done job, then penalises the worker", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    const res = await uncomplete(leader, jobId, { reason: "undone" });
    expect(res.status).toBe(200);

    const rows = await ledgerFor(jobId);
    expect(rows.find((r) => r.kind === "work_reversal")).toMatchObject({ points: -10, user_id: childId });
    expect(rows.find((r) => r.kind === "assignment_reversal")).toMatchObject({
      points: -2,
      user_id: leaderId,
    });
    expect(rows.filter((r) => r.kind.startsWith("verification"))).toHaveLength(0);
    expect(rows.find((r) => r.kind === "uncompletion_worker_penalty")).toMatchObject({ points: -3 });
    expect(rows.filter((r) => r.kind === "uncompletion_verifier_penalty")).toHaveLength(0);
    expect(await pointsOf(childId, householdId)).toBe(-3);
  });

  it("reverses only the approval fee when a rejection came first", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const verifierId = await addHouseholdMember(householdId, "helper", "Verifier");
    const verifier = await signInAs(verifierId);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, {
      points: 10,
      assignedTo: childId,
      verify: true,
    });

    await submit(kid, jobId);
    const rejectedReviewId = await pendingReviewId(jobId);
    const rejected = await verifier.invokeHandler(
      "/api/reviews/[reviewId]",
      "PUT",
      { status: "rejected" },
      { reviewId: rejectedReviewId },
    );
    expect(rejected.status).toBe(200);

    await submit(kid, jobId);
    const approvedReviewId = await approve(verifier, jobId);

    // Rejection fee (2) + approval fee (2) + work (10) + assignment (2).
    expect(await pointsOf(verifierId, householdId)).toBe(4);

    const res = await uncomplete(leader, jobId, { reason: "undo approval" });
    expect(res.status).toBe(200);

    const rows = await ledgerFor(jobId);
    const verification = rows.filter((r) => r.kind === "verification");
    expect(verification).toHaveLength(2); // both historical fees stand
    const reversal = rows.filter((r) => r.kind === "verification_reversal");
    expect(reversal).toHaveLength(1);
    expect(reversal[0]).toMatchObject({ review_id: approvedReviewId, points: -2 });
    expect(reversal.some((r) => r.review_id === rejectedReviewId)).toBe(false);
    // 4 - 2 reversal - 2 penalty.
    expect(await pointsOf(verifierId, householdId)).toBe(0);
    expect(await pointsOf(leaderId, householdId)).toBe(0);
    await assertLedgerParity(householdId);
  });

  it("re-completion pays a new cycle and a second undo reverses the new cycle only", async () => {
    const { leader, leaderId, verifier, verifierId, kid, childId, householdId, jobId } =
      await completedVerifiedJob();

    expect((await uncomplete(leader, jobId, { reason: "first undo", waivePenalty: true })).status).toBe(200);
    expect((await jobRow(jobId)).completion_cycle).toBe(1);

    // Re-completion: a fresh submission and approval pay cycle 1.
    await submit(kid, jobId);
    await approve(verifier, jobId);
    expect((await jobRow(jobId)).completion_cycle).toBe(1);
    expect(await pointsOf(childId, householdId)).toBe(10);
    expect(await pointsOf(leaderId, householdId)).toBe(2);
    expect(await pointsOf(verifierId, householdId)).toBe(2);

    const cycleOne = (await ledgerFor(jobId)).filter((r) => r.cycle === 1);
    expect(cycleOne.find((r) => r.kind === "work")).toMatchObject({ points: 10, user_id: childId });
    expect(cycleOne.find((r) => r.kind === "assignment")).toMatchObject({ points: 2, user_id: leaderId });
    expect(cycleOne.find((r) => r.kind === "verification")).toMatchObject({
      points: 2,
      user_id: verifierId,
    });
    const cycleOneReviewId = cycleOne.find((r) => r.kind === "verification").review_id;

    // Undo the new cycle; the cycle-0 rows and reversals stay untouched.
    expect((await uncomplete(leader, jobId, { reason: "second undo", waivePenalty: true })).status).toBe(200);
    const rows = await ledgerFor(jobId);
    expect(rows.filter((r) => r.cycle === 1 && r.kind === "work_reversal")).toHaveLength(1);
    expect(rows.filter((r) => r.cycle === 1 && r.kind === "assignment_reversal")).toHaveLength(1);
    expect(rows.filter((r) => r.cycle === 1 && r.kind === "verification_reversal")).toMatchObject([
      { review_id: cycleOneReviewId, points: -2 },
    ]);
    // The first undo's reversals are still the only cycle-0 ones.
    expect(rows.filter((r) => r.cycle === 0 && r.kind === "work_reversal")).toHaveLength(1);
    expect((await jobRow(jobId)).completion_cycle).toBe(2);
    await assertLedgerParity(householdId);
  });

  it("transitions a legacy done job with no ledger rows and no crash", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const listId = await createListFixture(householdId);
    const jobId = `job-legacy-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await getDb()!
      .prepare(
        `INSERT INTO jobs (id, list_id, name, points, points_base, status, assigned_to,
                           completed_at, created_at, updated_at)
         VALUES (?, ?, 'Legacy done', 0, 0, 'done', NULL, ?, ?, ?)`,
      )
      .run(jobId, listId, now, now, now);

    const res = await uncomplete(leader, jobId, { reason: "legacy undo" });
    expect(res.status).toBe(200);
    expect(await jobRow(jobId)).toMatchObject({ status: "doing", completion_cycle: 1 });
    expect((await ledgerFor(jobId))).toHaveLength(0);
    expect(
      (await getDb()!
        .prepare(`SELECT count(*)::int AS n FROM job_history WHERE job_id = ? AND action = 'uncompleted'`)
        .get(jobId)) as any,
    ).toMatchObject({ n: 1 });
    // No worker, so no penalty even though penalties are enabled.
    expect((await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM points_ledger WHERE job_id = ?`)
      .get(jobId)) as any).toMatchObject({ n: 0 });
    expect(leaderId).toBeTruthy();
  });

  it("auto-forgives the new debits when negative_from_undos is off", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    await getDb()!
      .prepare(`UPDATE household_points_settings SET negative_from_undos = false WHERE household_id = ?`)
      .run(householdId);

    const res = await uncomplete(leader, jobId, { reason: "undo while negative off" });
    expect(res.status).toBe(200);

    // Only the new negative rows are forgiven; the balance cannot go below zero.
    expect(await pointsOf(childId, householdId)).toBe(0);
    expect(await pointsOf(leaderId, householdId)).toBe(0);
    const rows = await ledgerFor(jobId);
    const forgiveness = rows.filter((r) => r.kind === "forgiveness");
    expect(forgiveness.length).toBeGreaterThan(0);
    expect(rows.find((r) => r.kind === "uncompletion_worker_penalty")).toMatchObject({
      points: -3,
      covered_points: 3,
    });
    await assertLedgerParity(householdId);
  });

  it("may go negative when negative_from_undos is on", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    await uncomplete(leader, jobId, { reason: "undo allowed negative" });
    expect(await pointsOf(childId, householdId)).toBe(-3);
  });

  it("transitions but writes no reversal when points were off at completion", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await getDb()!
      .prepare(`UPDATE household_points_settings SET points_enabled = false WHERE household_id = ?`)
      .run(householdId);
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(await ledgerFor(jobId)).toHaveLength(0);

    const res = await uncomplete(leader, jobId, { reason: "points were off" });
    expect(res.status).toBe(200);
    expect(await jobRow(jobId)).toMatchObject({ status: "doing", completion_cycle: 1 });
    expect(await ledgerFor(jobId)).toHaveLength(0);
    expect(await pointsOf(childId, householdId)).toBe(0);

    const history = (await getDb()!
      .prepare(`SELECT details FROM job_history WHERE job_id = ? AND action = 'uncompleted'`)
      .get(jobId)) as any;
    expect(history.details).toContain("no penalties");
  });

  it("says penalties disabled when the un-completion penalty switch is off", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect((await ledgerFor(jobId)).some((r) => r.kind === "work")).toBe(true);

    await getDb()!
      .prepare(`UPDATE household_points_settings SET uncompletion_penalty_enabled = false WHERE household_id = ?`)
      .run(householdId);
    const res = await uncomplete(leader, jobId, { reason: "penalty switch off" });
    expect(res.status).toBe(200);

    const history = (await getDb()!
      .prepare(`SELECT details FROM job_history WHERE job_id = ? AND action = 'uncompleted'`)
      .get(jobId)) as any;
    expect(history.details).toContain("penalties disabled");
  });

  it("does not penalise the worker for a cycle that paid nothing, even after points are re-enabled", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });

    await getDb()!
      .prepare(`UPDATE household_points_settings SET points_enabled = false WHERE household_id = ?`)
      .run(householdId);
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(await ledgerFor(jobId)).toHaveLength(0);

    // Re-enable: the old cycle still never paid a `work` row, so un-completing it
    // must not charge the worker a penalty (and the balance stays at zero).
    await getDb()!
      .prepare(`UPDATE household_points_settings SET points_enabled = true WHERE household_id = ?`)
      .run(householdId);

    const res = await uncomplete(leader, jobId, {
      reason: "no paid cycle",
      waivePenalty: false,
    });
    expect(res.status).toBe(200);
    expect(await jobRow(jobId)).toMatchObject({ status: "doing", completion_cycle: 1 });
    const rows = await ledgerFor(jobId);
    expect(rows.filter((r) => r.kind === "uncompletion_worker_penalty")).toHaveLength(0);
    expect(rows.filter((r) => r.kind === "work_reversal")).toHaveLength(0);
    expect(await pointsOf(childId, householdId)).toBe(0);
    const history = (await getDb()!
      .prepare(`SELECT details FROM job_history WHERE job_id = ? AND action = 'uncompleted'`)
      .get(jobId)) as any;
    expect(history.details).toContain("no penalties");
    await assertLedgerParity(householdId);
  });
});

describe("P3 un-completion endpoint", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("is leader-only: a PIN child session is a 403", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    const res = await uncomplete(kid, jobId, { reason: "kid tries" });
    expect(res.status).toBe(403);
    expect((await jobRow(jobId)).status).toBe("done");
  });

  it("requires a non-blank reason", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect((await uncomplete(leader, jobId, {})).status).toBe(400);
    expect((await uncomplete(leader, jobId, { reason: "   " })).status).toBe(400);
    expect((await jobRow(jobId)).status).toBe("done");
  });

  it("maps a not-done job to 409", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });

    const res = await uncomplete(leader, jobId, { reason: "not done yet" });
    expect(res.status).toBe(409);
  });

  it("returns 404 for a job in another household", async () => {
    const mine = new TestHarness();
    await signInAndGetHousehold(mine);
    const other = new TestHarness();
    const { householdId: otherHousehold } = await signInAndGetHousehold(
      other,
      "other-uncomplete@choretle.dev",
    );
    const { harness: otherKid, childId } = await signInAsChild(otherHousehold);
    const jobId = await createJob(other, otherHousehold, { points: 10, assignedTo: childId });
    await otherKid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await otherKid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    const res = await uncomplete(mine, jobId, { reason: "not mine" });
    expect(res.status).toBe(404);
    expect((await jobRow(jobId)).status).toBe("done");
  });

  it("un-completes successfully and answers 409 on replay", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    const res = await uncomplete(leader, jobId, { reason: "replay check" });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.job).toMatchObject({ status: "doing", completionCycle: 1 });

    const replay = await uncomplete(leader, jobId, { reason: "replay check" });
    expect(replay.status).toBe(409);
  });
});

describe("un-completion MRU on the session", () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function mruOnMe(harness: TestHarness): Promise<number | undefined> {
    const me = await harness.invokeHandler("/api/auth/me", "GET");
    expect(me.status).toBe(200);
    return me.body.lastWaiveUncompletionPenalty;
  }

  it("starts at 0, becomes 1 after a waived un-completion and 0 after a non-waived one", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);

    expect(await mruOnMe(leader)).toBe(0);

    const firstJob = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId: firstJob });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId: firstJob });
    expect((await uncomplete(leader, firstJob, { reason: "waive", waivePenalty: true })).status).toBe(200);
    expect(await mruOnMe(leader)).toBe(1);

    const secondJob = await createJob(leader, householdId, { points: 10, assignedTo: childId });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId: secondJob });
    await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId: secondJob });
    expect((await uncomplete(leader, secondJob, { reason: "no waive", waivePenalty: false })).status).toBe(200);
    expect(await mruOnMe(leader)).toBe(0);
  });
});
