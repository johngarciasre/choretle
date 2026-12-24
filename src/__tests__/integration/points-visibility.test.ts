/**
 * P4b-iii: session visibility flags and the leaderboard-off kiosk surfaces.
 *
 * `/api/auth/me` is the single source of the effective points/leaderboard
 * flags; the kiosk leaderboard, medals and wallboard read the same settings and
 * hide only their competitive parts when the leaderboard is off.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./harness";
import { addHouseholdMember, createListFixture, signInAndGetHousehold } from "./fixtures";
import { hashToken } from "@/lib/session";

async function setSettings(householdId: string, patch: Record<string, boolean>): Promise<void> {
  const columns: Record<string, string> = {
    pointsEnabled: "points_enabled",
    leaderboardEnabled: "leaderboard_enabled",
  };
  for (const [key, value] of Object.entries(patch)) {
    await getDb()!
      .prepare(`UPDATE household_points_settings SET ${columns[key]} = ? WHERE household_id = ?`)
      .run(value, householdId);
  }
}

/** Insert a completed job so the wallboard sees a non-zero week. */
async function seedCompletedJob(householdId: string, points: number): Promise<void> {
  const userId = await addHouseholdMember(householdId, "child", "Worker");
  const listId = await createListFixture(householdId);
  const now = new Date().toISOString();
  await getDb()!
    .prepare(
      `INSERT INTO jobs (id, list_id, name, points, status, assigned_to, assigned_by, created_at, updated_at, completed_at)
       VALUES (?, ?, 'Done chore', ?, 'done', ?, ?, ?, ?, ?)`,
    )
    .run(`job-vis-${randomUUID()}`, listId, points, userId, userId, now, now, now);
}

/** A PIN-session harness: a kid membership plus a server-side session row. */
async function kidSession(householdId: string): Promise<TestHarness> {
  const userId = await addHouseholdMember(householdId, "child", "PIN Kid");
  const membership = (await getDb()!
    .prepare(`SELECT id FROM memberships WHERE user_id = ? AND household_id = ?`)
    .get(userId, householdId)) as { id: string };
  const token = `token-${randomUUID()}`;
  const now = new Date().toISOString();
  await getDb()!
    .prepare(
      `INSERT INTO sessions (id, kind, membership_id, household_id, mode, token_hash, device_label,
                             created_at, last_seen_at, expires_at, revoked_at)
       VALUES (?, 'kid', ?, ?, 'own', ?, 'test', ?, ?, ?, NULL)`,
    )
    .run(
      `sess-${randomUUID()}`,
      membership.id,
      householdId,
      hashToken(token),
      now,
      now,
      new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    );
  const harness = new TestHarness();
  harness.getCookieJar().set("cs-kid", token);
  return harness;
}

describe("session visibility flags", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("defaults to points and leaderboard on", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const me = await harness.invokeHandler("/api/auth/me", "GET");
    expect(me.status).toBe(200);
    expect(me.body.pointsEnabled).toBe(true);
    expect(me.body.leaderboardEnabled).toBe(true);
    // Existing fields stay.
    expect(me.body.authenticated).toBe(true);
    expect(me.body.user.id).toBeTruthy();
  });

  it("reports the leaderboard off while points stay on", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await setSettings(householdId, { leaderboardEnabled: false });

    const me = await harness.invokeHandler("/api/auth/me", "GET");
    expect(me.body.pointsEnabled).toBe(true);
    expect(me.body.leaderboardEnabled).toBe(false);
  });

  it("reports both off when points are off", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await setSettings(householdId, { pointsEnabled: false });

    const me = await harness.invokeHandler("/api/auth/me", "GET");
    expect(me.body.pointsEnabled).toBe(false);
    expect(me.body.leaderboardEnabled).toBe(false);
  });

  it("gives a PIN session the same effective flags", async () => {
    const leader = new TestHarness();
    const { householdId } = await signInAndGetHousehold(leader);
    const kid = await kidSession(householdId);

    expect((await kid.invokeHandler("/api/auth/me", "GET")).body).toMatchObject({
      authenticated: true,
      pointsEnabled: true,
      leaderboardEnabled: true,
    });

    await setSettings(householdId, { leaderboardEnabled: false });
    expect((await kid.invokeHandler("/api/auth/me", "GET")).body).toMatchObject({
      pointsEnabled: true,
      leaderboardEnabled: false,
    });

    await setSettings(householdId, { pointsEnabled: false });
    expect((await kid.invokeHandler("/api/auth/me", "GET")).body).toMatchObject({
      pointsEnabled: false,
      leaderboardEnabled: false,
    });
  });
});

describe("kiosk leaderboard honours the leaderboard setting", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("returns ranked members while the leaderboard is on", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await addHouseholdMember(householdId, "child", "Runner");

    const res = await harness.invokeHandler("/api/kiosk/leaderboard", "GET");
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.members.length).toBeGreaterThan(0);
    expect(res.body.members[0]).toMatchObject({
      user: expect.objectContaining({ id: expect.any(String) }),
      points: expect.any(Number),
      streakDays: expect.any(Number),
    });
  });

  it("ships an empty list when the leaderboard is off, even with points on", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await setSettings(householdId, { leaderboardEnabled: false });

    const res = await harness.invokeHandler("/api/kiosk/leaderboard", "GET");
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(false);
    expect(res.body.members).toEqual([]);
    expect(res.body.household.name).toBeTruthy();
  });
});

describe("medals are a competitive surface", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("returns medals while the leaderboard is on", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const res = await harness.invokeHandler("/api/medals", "GET");
    expect(res.status).toBe(200);
    expect(res.body.medals.length).toBeGreaterThan(0);
  });

  it("returns no medals when the leaderboard is off", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await setSettings(householdId, { leaderboardEnabled: false });

    const res = await harness.invokeHandler("/api/medals", "GET");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ medals: [] });
  });

  it("returns no medals when points are off", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await setSettings(householdId, { pointsEnabled: false });

    const res = await harness.invokeHandler("/api/medals", "GET");
    expect(res.body).toEqual({ medals: [] });
  });
});

describe("wallboard carries the flags and hides points when dark", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("reports both flags on in the normal case", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const res = await harness.invokeHandler("/api/kiosk/wallboard", "GET");
    expect(res.status).toBe(200);
    expect(res.body.pointsEnabled).toBe(true);
    expect(res.body.leaderboardEnabled).toBe(true);
  });

  it("keeps points on but hides the leaderboard flag when only the leaderboard is off", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await setSettings(householdId, { leaderboardEnabled: false });

    const res = await harness.invokeHandler("/api/kiosk/wallboard", "GET");
    expect(res.body.pointsEnabled).toBe(true);
    expect(res.body.leaderboardEnabled).toBe(false);
  });

  it("zeroes the week's points when points are off without changing completion totals", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await seedCompletedJob(householdId, 12);

    const on = await harness.invokeHandler("/api/kiosk/wallboard", "GET");
    expect(on.body.week.points).toBe(12);
    const completedJobs = on.body.week.completedJobs;

    await setSettings(householdId, { pointsEnabled: false });
    const off = await harness.invokeHandler("/api/kiosk/wallboard", "GET");
    expect(off.body.pointsEnabled).toBe(false);
    expect(off.body.week.points).toBe(0);
    expect(off.body.week.completedJobs).toBe(completedJobs);
  });
});
