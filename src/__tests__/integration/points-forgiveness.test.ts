/**
 * P2b: the leader-only amnesty / forgiveness endpoint.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { TestHarness } from "./harness";
import { addHouseholdMember, signInAndGetHousehold } from "./fixtures";
import { awardPoints } from "@/lib/points/award";

async function award(userId: string, householdId: string, kind: string, points: number): Promise<void> {
  const result = await awardPoints({ householdId, userId, kind: kind as any, points });
  expect(result.awarded).toBe(true);
}

async function balanceOf(userId: string, householdId: string): Promise<number> {
  const row = (await getDb()!
    .prepare(`SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`)
    .get(userId, householdId)) as any;
  return row.points_total;
}

async function debt(userId: string, householdId: string): Promise<void> {
  await award(userId, householdId, "work", 30);
  await award(userId, householdId, "loss_penalty", -20);
  await award(userId, householdId, "work_reversal", -20);
}

async function rowsFor(userId: string): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT * FROM points_ledger WHERE user_id = ? ORDER BY created_at, id`)
    .all(userId)) as any[];
}

function forgive(
  harness: TestHarness,
  userId: string,
  body: Record<string, unknown>,
) {
  return harness.invokeHandler(
    "/api/members/[userId]/points/forgiveness",
    "POST",
    body,
    { userId },
  );
}

describe("points forgiveness endpoint", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("is leader-only", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kidId = await addHouseholdMember(householdId);
    const kid = new TestHarness();
    await kid.invokeHandler("/api/auth/signin", "POST", {
      email: `${kidId}@choretle.dev`,
      password: "test",
    });

    const res = await forgive(kid, kidId, { amount: 0, type: "lost" });
    expect(res.status).toBe(403);
  });

  it("returns 404 for a member of another household", async () => {
    const mine = new TestHarness();
    await signInAndGetHousehold(mine);
    const other = new TestHarness();
    const { householdId: otherHousehold, userId: otherUser } = await signInAndGetHousehold(
      other,
      "other-forgive@choretle.dev",
    );
    expect(otherHousehold).toBeTruthy();

    const res = await forgive(mine, otherUser, { amount: 0, type: null });
    expect(res.status).toBe(404);
  });

  it("rejects malformed amounts and types", async () => {
    const leader = new TestHarness();
    const { userId } = await signInAndGetHousehold(leader);

    for (const amount of [-2, 1.5, "3", undefined]) {
      const res = await forgive(leader, userId, { amount, type: "lost" });
      expect(res.status).toBe(400);
    }
    const badType = await forgive(leader, userId, { amount: 0, type: "everything" });
    expect(badType.status).toBe(400);
  });

  it("gates full and partial forgiveness but allows amnesty", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    await debt(userId, householdId);

    expect((await forgive(leader, userId, { amount: -1, type: "lost" })).status).toBe(403);
    expect((await forgive(leader, userId, { amount: 5, type: "lost" })).status).toBe(403);

    const amnesty = await forgive(leader, userId, { amount: 0, type: "lost" });
    expect(amnesty.status).toBe(200);
    expect(amnesty.body).toMatchObject({ success: true, refund: 10, balance: 0, type: "lost" });
  });

  it("amnesty wipes to zero and leaves the other category outstanding", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    await debt(userId, householdId);

    const res = await forgive(leader, userId, { amount: 0, type: "lost" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ refund: 10, balance: 0, type: "lost" });

    const rows = await rowsFor(userId);
    const amnesty = rows.find((row) => row.kind === "amnesty")!;
    expect(amnesty).toMatchObject({ points: 10, source: "amnesty" });
    expect(rows.find((row) => row.kind === "loss_penalty")).toMatchObject({
      covered_points: 10,
      covered_by: amnesty.id,
    });
    expect(rows.find((row) => row.kind === "work_reversal")).toMatchObject({ covered_points: 0 });
    expect(await balanceOf(userId, householdId)).toBe(0);
  });

  it("full forgiveness may pass zero when enabled", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET full_forgiveness_enabled = true WHERE household_id = ?`)
      .run(householdId);
    await debt(userId, householdId);

    const res = await forgive(leader, userId, { amount: -1, type: null });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ refund: 40, balance: 30, type: null });
    expect(await balanceOf(userId, householdId)).toBe(30);

    const rows = await rowsFor(userId);
    const forgiveness = rows.find((row) => row.kind === "forgiveness")!;
    const covered = rows
      .filter((row) => row.covered_by === forgiveness.id)
      .reduce((total, row) => total + row.covered_points, 0);
    expect(covered).toBe(forgiveness.points);
    const sum = (await getDb()!
      .prepare(`SELECT sum(points)::int AS n FROM points_ledger WHERE user_id = ?`)
      .get(userId)) as any;
    expect(sum.n).toBe(await balanceOf(userId, householdId));
  });

  it("a second action only sees uncovered debt", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    await debt(userId, householdId);

    const first = await forgive(leader, userId, { amount: 0, type: null });
    const second = await forgive(leader, userId, { amount: 0, type: null });
    expect(first.body).toMatchObject({ refund: 10, balance: 0 });
    // Debt remains in the other category, but amnesty cannot go below zero, so
    // the second call is a legitimate no-op rather than a second refund.
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ refund: 0, balance: 0 });

    const sum = (await getDb()!
      .prepare(`SELECT sum(points)::int AS n FROM points_ledger WHERE user_id = ?`)
      .get(userId)) as any;
    expect(sum.n).toBe(await balanceOf(userId, householdId));
  });

  it("refuses when there is no debt", async () => {
    const leader = new TestHarness();
    const { userId } = await signInAndGetHousehold(leader);

    const res = await forgive(leader, userId, { amount: 0, type: null });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/no outstanding debt/i);
  });

  it("lets a leader forgive another member's debt", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const memberId = await addHouseholdMember(householdId, "child", "Debtor");
    await debt(memberId, householdId);

    const res = await forgive(leader, memberId, { amount: 0, type: "lost" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ refund: 10, balance: 0 });
    expect(await balanceOf(memberId, householdId)).toBe(0);
    expect(await balanceOf(leaderId, householdId)).toBe(0);

    const amnesty = (await rowsFor(memberId)).find((row) => row.kind === "amnesty")!;
    expect(amnesty.actor_id).toBe(leaderId);
    // F8: the row records the requested category and the actor.
    expect(amnesty.note).toContain("lost");
    expect(amnesty.note).toContain(leaderId);
  });

  it("returns a clean 409 when points are disabled", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    await debt(userId, householdId);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET points_enabled = false WHERE household_id = ?`)
      .run(householdId);

    const res = await forgive(leader, userId, { amount: 0, type: "lost" });
    expect(res.status).toBe(409);
    expect(res.status).not.toBe(500);
    expect(res.body.error).toMatch(/points are (turned )?off/i);
  });

  it("auto-forgiveness with prior other-category debt covers only the new row", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET negative_from_lost = false WHERE household_id = ?`)
      .run(householdId);
    await award(userId, householdId, "work_reversal", -20);
    await award(userId, householdId, "loss_penalty", -10);

    expect(await balanceOf(userId, householdId)).toBe(-20);
    const rows = await rowsFor(userId);
    const loss = rows.find((row) => row.kind === "loss_penalty")!;
    const undos = rows.find((row) => row.kind === "work_reversal")!;
    const auto = rows.find((row) => row.kind === "forgiveness")!;
    expect(auto).toMatchObject({ points: 10, source: "auto_forgiveness" });
    expect(loss.covered_points).toBe(10);
    expect(loss.covered_by).toBe(auto.id);
    expect(undos.covered_points).toBe(0);
  });

  it("amnesty with a positive balance and outstanding debt is a 200 no-op", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    await award(userId, householdId, "work", 50);
    await award(userId, householdId, "loss_penalty", -20);

    const res = await forgive(leader, userId, { amount: 0, type: "lost" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, refund: 0, balance: 30 });
    expect(await balanceOf(userId, householdId)).toBe(30);
  });

  it("caps partial forgiveness at the outstanding debt", async () => {
    const leader = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(leader);
    await getDb()!
      .prepare(`UPDATE household_points_settings SET full_forgiveness_enabled = true WHERE household_id = ?`)
      .run(householdId);
    await debt(userId, householdId);

    const res = await forgive(leader, userId, { amount: 999, type: "lost" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ refund: 20, balance: 10, type: "lost" });
    expect(await balanceOf(userId, householdId)).toBe(10);
  });
});
