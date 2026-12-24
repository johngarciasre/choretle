/**
 * P2a: loss penalties and the loss assignment fee.
 *
 * Loss uses the pre-boost `base + adjustment` and rounds penalties up. Fees and
 * penalties are independent switches; administrative reasons stay neutral.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { TestHarness } from "./harness";
import { createListFixture, signInAndGetHousehold, signInAsChild } from "./fixtures";
import { resolveLostJob, type LossReason } from "@/lib/jobLoss";

async function makeJob(
  leader: TestHarness,
  householdId: string,
  opts: {
    points?: number;
    assignedTo?: string;
    base?: number;
    adjustment?: number;
    bonus?: number;
  } = {},
): Promise<string> {
  const listId = await createListFixture(householdId);
  const created = await leader.invokeHandler("/api/jobs", "POST", {
    listId,
    name: "Loss chore",
    points: opts.points ?? 10,
    assignedTo: opts.assignedTo,
  });
  expect(created.status).toBe(200);
  if (
    opts.base !== undefined ||
    opts.adjustment !== undefined ||
    opts.bonus !== undefined
  ) {
    await getDb()!
      .prepare(
        `UPDATE jobs SET points_base = ?, points_adjustment = ?, points_bonus_pct = ? WHERE id = ?`,
      )
      .run(opts.base ?? 0, opts.adjustment ?? 0, opts.bonus ?? 0, created.body.id);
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

async function lose(jobId: string, reason: LossReason = "superseded"): Promise<boolean> {
  return resolveLostJob(getDb(), jobId, reason);
}

describe("loss penalties and fees", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("penalises the worker and pays the human assigner", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { childId } = await signInAsChild(householdId);
    const jobId = await makeJob(leader, householdId, { points: 10, assignedTo: childId });

    expect(await lose(jobId)).toBe(true);

    expect(await pointsOf(childId, householdId)).toBe(-3);
    expect(await pointsOf(leaderId, householdId)).toBe(2);
    const rows = await ledgerFor(jobId);
    const penalty = rows.find((row) => row.kind === "loss_penalty")!;
    const fee = rows.find((row) => row.kind === "assignment")!;
    expect(penalty).toMatchObject({
      user_id: childId,
      points: -3,
      source: "loss",
    });
    expect(penalty.previous_transaction_id).toBeNull();
    expect(fee).toMatchObject({
      user_id: leaderId,
      points: 2,
      source: "loss",
    });
    expect(fee.previous_transaction_id).toBe(penalty.id);
  });

  it("adds the self-assign extra and pays no fee on a self-assigned loss", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    const jobId = await makeJob(leader, householdId, { points: 10, assignedTo: userId });

    await lose(jobId);

    expect(await pointsOf(userId, householdId)).toBe(-4);
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "assignment")).toHaveLength(0);
  });

  it("penalises rotation work but pays no fee", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { childId } = await signInAsChild(householdId);
    const jobId = await makeJob(leader, householdId, { points: 10, assignedTo: childId });
    await getDb()!.prepare(`UPDATE jobs SET assigned_by = NULL WHERE id = ?`).run(jobId);

    await lose(jobId);

    expect(await pointsOf(childId, householdId)).toBe(-3);
    expect(await pointsOf(leaderId, householdId)).toBe(0);
    expect((await ledgerFor(jobId)).filter((row) => row.kind === "assignment")).toHaveLength(0);
  });

  it("leaves administrative losses neutral", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { childId } = await signInAsChild(householdId);

    for (const reason of ["slate_inactive", "removed_from_slate"] as const) {
      const nextJob = await makeJob(leader, householdId, { points: 10, assignedTo: childId });
      await lose(nextJob, reason);
      expect(await pointsOf(childId, householdId)).toBe(0);
      expect(await pointsOf(leaderId, householdId)).toBe(0);
      expect(await ledgerFor(nextJob)).toHaveLength(0);
    }
  });

  it("keeps fees and penalties independent", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { childId } = await signInAsChild(householdId);

    await getDb()!
      .prepare(`UPDATE household_points_settings SET fees_enabled = false WHERE household_id = ?`)
      .run(householdId);
    const feesOff = await makeJob(leader, householdId, { points: 10, assignedTo: childId });
    await lose(feesOff);
    expect(await pointsOf(childId, householdId)).toBe(-3);
    expect(await pointsOf(leaderId, householdId)).toBe(0);

    await getDb()!
      .prepare(
        `UPDATE household_points_settings
            SET fees_enabled = true, penalties_enabled = false
          WHERE household_id = ?`,
      )
      .run(householdId);
    const penaltiesOff = await makeJob(leader, householdId, { points: 10, assignedTo: childId });
    await lose(penaltiesOff);
    expect(await pointsOf(childId, householdId)).toBe(-3);
    expect(await pointsOf(leaderId, householdId)).toBe(2);
    expect((await ledgerFor(penaltiesOff)).filter((row) => row.kind === "loss_penalty")).toHaveLength(0);
  });

  it("uses pre-boost base + adjustment for both penalty and fee", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { childId } = await signInAsChild(householdId);
    const jobId = await makeJob(leader, householdId, {
      points: 18,
      assignedTo: childId,
      base: 10,
      adjustment: 5,
      bonus: 20,
    });

    await lose(jobId);

    // ceil(15 × 25%) = 4, not ceil(18 × 25%) = 5; floor(15 × 25%) = 3.
    expect((await ledgerFor(jobId)).find((row) => row.kind === "loss_penalty")).toMatchObject({
      points: -4,
    });
    expect((await ledgerFor(jobId)).find((row) => row.kind === "assignment")).toMatchObject({
      points: 3,
    });
  });

  it("uses household rate changes", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { childId } = await signInAsChild(householdId);
    await getDb()!
      .prepare(
        `UPDATE household_points_settings
            SET loss_penalty_pct = 50, assignment_fee_pct = 10
          WHERE household_id = ?`,
      )
      .run(householdId);
    const jobId = await makeJob(leader, householdId, { points: 10, assignedTo: childId });

    await lose(jobId);

    expect((await ledgerFor(jobId)).find((row) => row.kind === "loss_penalty")).toMatchObject({
      points: -5,
    });
    expect((await ledgerFor(jobId)).find((row) => row.kind === "assignment")).toMatchObject({
      points: 1,
    });
    expect(await pointsOf(childId, householdId)).toBe(-5);
    expect(await pointsOf(leaderId, householdId)).toBe(1);
  });

  it("keeps the ledger sum equal to the cached total", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { childId } = await signInAsChild(householdId);
    const jobId = await makeJob(leader, householdId, { points: 10, assignedTo: childId });

    await lose(jobId);

    const sums = (await getDb()!
      .prepare(
        `SELECT user_id, sum(points)::int AS total FROM points_ledger
          WHERE household_id = ? GROUP BY user_id`,
      )
      .all(householdId)) as any[];
    const byUser = new Map(sums.map((row) => [row.user_id, row.total]));
    expect(byUser.get(childId)).toBe(await pointsOf(childId, householdId));
    expect(byUser.get(leaderId)).toBe(await pointsOf(leaderId, householdId));
  });

  it("stays pre-boost when the job was boosted", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { childId } = await signInAsChild(householdId);
    const jobId = await makeJob(leader, householdId, {
      points: 12,
      assignedTo: childId,
      base: 10,
      adjustment: 0,
      bonus: 20,
    });

    await lose(jobId);

    // ceil(10 × 25%) = 3, never ceil(12 × 25%) = 3 either, but the point is the
    // boost is not in the base; floor(10 × 25%) = 2 for the assigner.
    expect((await ledgerFor(jobId)).find((row) => row.kind === "loss_penalty")).toMatchObject({
      points: -3,
    });
    expect((await ledgerFor(jobId)).find((row) => row.kind === "assignment")).toMatchObject({
      points: 2,
    });
    expect(await pointsOf(childId, householdId)).toBe(-3);
    expect(await pointsOf(leaderId, householdId)).toBe(2);
  });

  it("pays the human assigner on an unclaimed manual pool job, with no worker penalty", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    // Manual create records the leader as assigned_by even with no assignee.
    const jobId = await makeJob(leader, householdId, { points: 10 });
    expect(await getDb()!.prepare(`SELECT assigned_to FROM jobs WHERE id = ?`).get(jobId))
      .toMatchObject({ assigned_to: null });

    await lose(jobId);

    expect(await pointsOf(leaderId, householdId)).toBe(2);
    const rows = await ledgerFor(jobId);
    expect(rows.filter((row) => row.kind === "loss_penalty")).toHaveLength(0);
    expect(rows.find((row) => row.kind === "assignment")).toMatchObject({
      user_id: leaderId,
      points: 2,
      source: "loss",
    });
  });
});
