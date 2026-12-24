/**
 * P4a: the job detail payload carries the pricing snapshot and its ledger.
 *
 * The breakdown needs to say how the final number was reached (`10 base + 5
 * adjustment + boost`) and which rows paid or charged the job. The ledger is
 * read only after the household and visibility gates, so it adds no reach.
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
import { hashToken } from "@/lib/session";

/** Give a harness a real PIN session, so `isRestrictedSession` sees a child. */
async function giveKidSession(harness: TestHarness, householdId: string, userId: string): Promise<void> {
  const db = getDb()!;
  const membership = (await db
    .prepare(`SELECT id FROM memberships WHERE user_id = ? AND household_id = ?`)
    .get(userId, householdId)) as { id: string };
  const token = `token-${crypto.randomUUID()}`;
  const now = new Date();
  await db
    .prepare(
      `INSERT INTO sessions (id, kind, membership_id, household_id, mode, token_hash, device_label,
                             created_at, last_seen_at, expires_at, revoked_at)
       VALUES (?, 'kid', ?, ?, 'own', ?, 'job-payload-test', ?, ?, ?, NULL)`,
    )
    .run(
      `sess-${crypto.randomUUID()}`,
      membership.id,
      householdId,
      hashToken(token),
      now.toISOString(),
      now.toISOString(),
      new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
    );
  harness.getCookieJar().set("cs-kid", token);
}

async function createJob(
  leader: TestHarness,
  householdId: string,
  opts: { points?: number; assignedTo?: string } = {},
): Promise<string> {
  const listId = await createListFixture(householdId);
  const created = await leader.invokeHandler("/api/jobs", "POST", {
    listId,
    name: "Payload chore",
    points: opts.points ?? 10,
    assignedTo: opts.assignedTo,
  });
  expect(created.status).toBe(200);
  return created.body.id as string;
}

describe("job detail payload", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("returns the snapshot fields and the job's ledger rows", async () => {
    const leader = new TestHarness();
    const { householdId, userId: leaderId } = await signInAndGetHousehold(leader);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: childId });

    const before = await leader.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId });
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({
      points: 10,
      pointsBase: 10,
      pointsAdjustment: 0,
      pointsBonusPct: 0,
      completionCycle: 0,
      assignedBy: leaderId,
      ledger: [],
    });

    expect((await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId })).status).toBe(200);

    const after = await leader.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId });
    expect(after.status).toBe(200);
    const kinds = (after.body.ledger as any[]).map((row) => row.kind).sort();
    expect(kinds).toEqual(["assignment", "work"]);
    const work = after.body.ledger.find((row: any) => row.kind === "work");
    expect(work).toMatchObject({
      id: expect.any(String),
      points: 10,
      cycle: 0,
      userId: childId,
      reviewId: null,
      source: "completion",
      note: expect.any(String),
      createdAt: expect.any(String),
    });
  });

  it("returns no ledger for a todo/pool job that has paid nothing", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const jobId = await createJob(leader, householdId, { points: 10 });

    const res = await leader.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId });
    expect(res.status).toBe(200);
    expect(res.body.ledger ?? []).toEqual([]);
  });

  it("returns 404 for a job in another household", async () => {
    const leader = new TestHarness();
    await signInAndGetHousehold(leader);
    const other = new TestHarness();
    const { householdId: otherHousehold, userId: otherLeader } = await signInAndGetHousehold(
      other,
      "other-payload@choretle.dev",
    );
    const foreignJob = await createJob(other, otherHousehold, { points: 10, assignedTo: otherLeader });

    const res = await leader.invokeHandler("/api/jobs/[jobId]", "GET", undefined, {
      jobId: foreignJob,
    });
    expect(res.status).toBe(404);
  });

  it("returns 404 (and no ledger) when a restricted session reads another child's job", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const jobId = await createJob(leader, householdId, { points: 10, assignedTo: aliceId });
    // Give the job a paid ledger row so a leak would be visible.
    await leader.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await leader.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    const bob = new TestHarness();
    await giveKidSession(bob, householdId, bobId);
    const res = await bob.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId });
    expect(res.status).toBe(404);
    expect(res.body.ledger).toBeUndefined();
  });
});
