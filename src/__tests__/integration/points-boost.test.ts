/**
 * P4a: per-member boost (0–35%) and its read-back through pricing.
 *
 * Boost is a membership column; the claim path re-prices a first assignment
 * through the shared pricing context, which is what proves the stored value is
 * the one the economy actually uses.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { TestHarness } from "./harness";
import { addHouseholdMember, createListFixture, signInAndGetHousehold, signInAsChild } from "./fixtures";

async function boostOf(userId: string, householdId: string): Promise<number> {
  const row = (await getDb()!
    .prepare(`SELECT points_bonus_pct FROM memberships WHERE user_id = ? AND household_id = ?`)
    .get(userId, householdId)) as any;
  return row?.points_bonus_pct ?? 0;
}

function boostUrl(): string {
  return "/api/household/members/[userId]/boost";
}

function putBoost(harness: TestHarness, userId: string, boostPct: any) {
  return harness.invokeHandler(boostUrl(), "PUT", { boostPct }, { userId });
}

describe("member boost route", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("sets 0 and 35 and reads them back", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const childId = await addHouseholdMember(householdId, "child", "Boosted");

    let res = await putBoost(leader, childId, 35);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, boostPct: 35 });
    expect(await boostOf(childId, householdId)).toBe(35);

    res = await putBoost(leader, childId, 0);
    expect(res.status).toBe(200);
    expect(await boostOf(childId, householdId)).toBe(0);
  });

  it("reads the boost back in the household member list", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const childId = await addHouseholdMember(householdId, "child", "Boosted");

    expect((await putBoost(leader, childId, 20)).status).toBe(200);

    const users = await leader.invokeHandler("/api/users", "GET");
    expect(users.status).toBe(200);
    const row = (users.body.users as any[]).find((user) => user.id === childId);
    expect(row?.pointsBonusPct).toBe(20);
  });

  it("rejects 36, -1 and a non-integer with 400", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const childId = await addHouseholdMember(householdId, "child", "Boosted");

    expect((await putBoost(leader, childId, 36)).status).toBe(400);
    expect((await putBoost(leader, childId, -1)).status).toBe(400);
    expect((await putBoost(leader, childId, 1.5)).status).toBe(400);
    expect((await putBoost(leader, childId, "5")).status).toBe(400);
    expect(await boostOf(childId, householdId)).toBe(0);
  });

  it("refuses a child session with 403", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);

    // Even targeting themselves, a child cannot author economy settings.
    expect((await putBoost(kid, childId, 35)).status).toBe(403);
    expect(await boostOf(childId, householdId)).toBe(0);
  });

  it("returns 404 for a member of another household", async () => {
    const leader = new TestHarness();
    await signInAndGetHousehold(leader);
    const other = new TestHarness();
    const { householdId: otherHousehold } = await signInAndGetHousehold(
      other,
      "other-boost@choretle.dev",
    );
    const foreignId = await addHouseholdMember(otherHousehold, "child", "Foreign");

    expect((await putBoost(leader, foreignId, 10)).status).toBe(404);
    expect(await boostOf(foreignId, otherHousehold)).toBe(0);
  });

  it("prices a claimed pool job with the stored boost", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const listId = await createListFixture(householdId);
    const created = await leader.invokeHandler("/api/jobs", "POST", {
      listId,
      name: "Boosted chore",
      points: 10,
    });
    expect(created.status).toBe(200);
    const jobId = created.body.id as string;

    expect((await putBoost(leader, childId, 35)).status).toBe(200);

    const claimed = await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { claim: true }, { jobId });
    expect(claimed.status).toBe(200);

    const job = (await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId)) as any;
    expect(job).toMatchObject({
      points_base: 10,
      points_bonus_pct: 35,
      points: 13, // floor(10 × 135 / 100)
      assigned_to: childId,
    });
  });
});
