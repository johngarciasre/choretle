import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold, addHouseholdMember, createListFixture, signInAsChild } from "./fixtures";
import { buildProfileView } from "@/lib/profile-view";
import { hashToken } from "@/lib/session";

const DAY = 24 * 60 * 60 * 1000;

/** A real PIN session, so `isRestrictedSession` sees a kid. */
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
       VALUES (?, 'kid', ?, ?, 'own', ?, 'profile-test', ?, ?, ?, NULL)`,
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

async function doneJob(
  harness: TestHarness,
  opts: { householdId: string; assignedTo: string; name: string; points: number; daysAgo: number },
): Promise<string> {
  const listId = await createListFixture(opts.householdId, new Date(Date.now() - opts.daysAgo * DAY));
  const created = await harness.invokeHandler("/api/jobs", "POST", {
    listId, name: opts.name, points: opts.points, assignedTo: opts.assignedTo,
  });
  expect(created.status).toBe(200);
  const done = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId: created.body.id });
  expect(done.status).toBe(200);
  getDb()!
    .prepare(`UPDATE jobs SET completed_at = ? WHERE id = ?`)
    .run(new Date(Date.now() - opts.daysAgo * DAY).toISOString(), created.body.id);
  return created.body.id;
}

describe("Profile API", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("feeds the profile page's view model with real numbers", async () => {
    const parent = new TestHarness();
    const { householdId, userId: parentId } = await signInAndGetHousehold(parent);
    const childId = await addHouseholdMember(householdId);

    await doneJob(parent, { householdId, assignedTo: childId, name: "Dishes", points: 10, daysAgo: 0 });
    await doneJob(parent, { householdId, assignedTo: childId, name: "Bins", points: 5, daysAgo: 10 });
    // Another member's work must not appear on this profile.
    await doneJob(parent, { householdId, assignedTo: parentId, name: "Garage", points: 99, daysAgo: 0 });

    const res = await parent.invokeHandler("/api/profile/[id]", "GET", undefined, { id: childId });
    expect(res.status).toBe(200);

    // The route contract the page depends on.
    expect(res.body.user).toMatchObject({ id: childId, role: "child", pointsTotal: 15 });
    expect(res.body.user.createdAt).toBeTruthy();
    expect(res.body.user.streakCount).toBe(1);
    expect(res.body.completedJobs).toHaveLength(2);

    const view = buildProfileView(res.body, Date.now());
    expect(view.user.name).toBe("Second Member");
    expect(view.stats).toMatchObject({
      totalPoints: 15,
      jobsCompleted: 2,
      streakDays: 1,
      averagePointsPerJob: 7.5,
    });
    expect(view.stats.pointsThisWeek).toBe(10);
    expect(view.stats.pointsLastWeek).toBe(5);
    expect(view.completions.map((c) => c.name).sort()).toEqual(["Bins", "Dishes"]);
    // Jobs without a task name still get a category, so the chart is never blank.
    expect(view.completions.every((c) => c.category.length > 0)).toBe(true);
  });

  it("reports a child's own points as awarded, not the task template's", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const childId = await addHouseholdMember(householdId);

    await doneJob(parent, { householdId, assignedTo: childId, name: "Sweep", points: 7, daysAgo: 0 });

    const res = await parent.invokeHandler("/api/profile/[id]", "GET", undefined, { id: childId });
    const view = buildProfileView(res.body, Date.now());

    expect(view.completions[0].points).toBe(7);
    expect(view.stats.totalPoints).toBe(7);
  });

  it("returns the member's ledger, helper earnings, forgiveness totals and negative flag", async () => {
    const parent = new TestHarness();
    const { householdId, userId: parentId } = await signInAndGetHousehold(parent);
    const childId = await addHouseholdMember(householdId);
    const db = getDb()!;

    const insert = (id: string, userId: string, kind: string, points: number, source: string | null = null) =>
      db
        .prepare(
          `INSERT INTO points_ledger (id, household_id, user_id, kind, points, cycle, source, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(id, householdId, userId, kind, points, source, new Date().toISOString());

    // The child's own history: helper work earns, work is not "helper earnings",
    // and the two debt-refund kinds are summed separately.
    await insert("pl-assignment", childId, "assignment", 2);
    await insert("pl-verification", childId, "verification", 3);
    await insert("pl-work", childId, "work", 10);
    await insert("pl-loss", childId, "loss_penalty", -30);
    await insert("pl-amnesty", childId, "amnesty", 5);
    await insert("pl-forgiveness", childId, "forgiveness", 2, "manual");
    // Someone else's row in the same household must not leak into this profile.
    await insert("pl-other", parentId, "work", 99);
    await db
      .prepare(`UPDATE memberships SET points_total = -8 WHERE user_id = ? AND household_id = ?`)
      .run(childId, householdId);

    const res = await parent.invokeHandler("/api/profile/[id]", "GET", undefined, { id: childId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      user: { id: childId, pointsTotal: -8 },
      helperEarnings: 5,
      amnestyTotal: 5,
      forgivenessTotal: 2,
      forgivenTotal: 7,
      negative: true,
    });
    expect((res.body.pointsLedger as any[]).map((row) => row.id).sort()).toEqual([
      "pl-amnesty",
      "pl-assignment",
      "pl-forgiveness",
      "pl-loss",
      "pl-verification",
      "pl-work",
    ]);
    expect(res.body.pointsLedger.find((row: any) => row.id === "pl-forgiveness")).toMatchObject({
      kind: "forgiveness",
      points: 2,
      cycle: 0,
      source: "manual",
      jobId: null,
      reviewId: null,
    });
  });

  it("caps the returned ledger at the latest 50 rows", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const childId = await addHouseholdMember(householdId);
    const db = getDb()!;
    const base = Date.parse("2026-01-01T00:00:00Z");

    for (let i = 0; i < 55; i++) {
      await db
        .prepare(
          `INSERT INTO points_ledger (id, household_id, user_id, kind, points, cycle, created_at)
           VALUES (?, ?, ?, 'adjustment', 1, 0, ?)`,
        )
        .run(`pl-cap-${i}`, householdId, childId, new Date(base + i * 1000).toISOString());
    }
    await db
      .prepare(`UPDATE memberships SET points_total = 55 WHERE user_id = ? AND household_id = ?`)
      .run(childId, householdId);

    const res = await parent.invokeHandler("/api/profile/[id]", "GET", undefined, { id: childId });
    expect(res.status).toBe(200);
    expect(res.body.pointsLedger).toHaveLength(50);
    // Newest first: the five oldest rows are the ones dropped.
    expect(res.body.pointsLedger[0].id).toBe("pl-cap-54");
    expect(res.body.pointsLedger[49].id).toBe("pl-cap-5");
    expect(res.body.negative).toBe(false);
  });

  it("hides another member's ledger from a restricted session", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const { childId } = await signInAsChild(householdId);
    const otherId = await addHouseholdMember(householdId);
    const kid = new TestHarness();
    await giveKidSession(kid, householdId, childId);

    const res = await kid.invokeHandler("/api/profile/[id]", "GET", undefined, { id: otherId });
    expect(res.status).toBe(403);
    expect(res.body.pointsLedger).toBeUndefined();
  });

  it("does not expose a member of another household", async () => {
    const mine = new TestHarness();
    await signInAndGetHousehold(mine);

    const other = new TestHarness();
    const otherIdentity = await signInAndGetHousehold(other, "other@choretle.dev");

    const res = await mine.invokeHandler("/api/profile/[id]", "GET", undefined, { id: otherIdentity.userId });
    expect(res.status).toBe(404);
  });
});

describe("Profile photo API", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("stores the child's own photo and exposes it on the profile", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const { harness: kid, childId } = await signInAsChild(householdId);
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";

    const put = await kid.invokeHandler("/api/profile/[id]", "PUT", { avatarUrl: png }, { id: childId });
    expect(put.status).toBe(200);
    expect(put.body.user.avatarUrl).toBe(png);

    const get = await parent.invokeHandler("/api/profile/[id]", "GET", undefined, { id: childId });
    expect(get.body.user.avatarUrl).toBe(png);

    const cleared = await kid.invokeHandler("/api/profile/[id]", "PUT", { avatarUrl: null }, { id: childId });
    expect(cleared.status).toBe(200);
    const afterClear = await parent.invokeHandler("/api/profile/[id]", "GET", undefined, { id: childId });
    expect(afterClear.body.user.avatarUrl).toBeNull();
  });

  it("lets a parent set a kid's photo, but not a child's peer", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const kidA = await addHouseholdMember(householdId);
    const { harness: kidB, childId: kidBId } = await signInAsChild(householdId);

    const byParent = await parent.invokeHandler("/api/profile/[id]", "PUT", { avatarUrl: "/api/avatars/u-mike.jpg" }, { id: kidA });
    expect(byParent.status).toBe(200);

    const byPeer = await kidB.invokeHandler("/api/profile/[id]", "PUT", { avatarUrl: "/api/avatars/u-mike.jpg" }, { id: kidA });
    expect(byPeer.status).toBe(403);

    const bySelf = await kidB.invokeHandler("/api/profile/[id]", "PUT", { avatarUrl: "/api/avatars/u-jan.jpg" }, { id: kidBId });
    expect(bySelf.status).toBe(200);
    expect(bySelf.body.user.avatarUrl).toBe("/api/avatars/u-jan.jpg");
  });

  it("accepts an uploaded picture sent as a data URL", async () => {
    const parent = new TestHarness();
    const { userId } = await signInAndGetHousehold(parent);
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";

    const res = await parent.invokeHandler("/api/profile/[id]", "PUT", { avatarUrl: png }, { id: userId });
    expect(res.status).toBe(200);
    expect(res.body.user.avatarUrl).toBe(png);
  });

  it("rejects off-site and non-image URLs", async () => {
    const parent = new TestHarness();
    const { userId } = await signInAndGetHousehold(parent);

    for (const avatarUrl of [
      "javascript:alert(1)",
      "//evil.example/x.png",
      "https://example.com/public-photo.jpg",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:text/html;base64,PGI+",
      "/avatars/u-mike.jpg",
      "/api/avatars/../../package.json",
      "/api/avatars/u-mike.svg",
      "not a url",
      42,
    ]) {
      const res = await parent.invokeHandler("/api/profile/[id]", "PUT", { avatarUrl }, { id: userId });
      expect(res.status, `avatarUrl=${String(avatarUrl)}`).toBe(400);
    }
  });

  it("won't touch a member of another household", async () => {
    const mine = new TestHarness();
    await signInAndGetHousehold(mine);

    const other = new TestHarness();
    const otherIdentity = await signInAndGetHousehold(other, "other@choretle.dev");

    const res = await mine.invokeHandler("/api/profile/[id]", "PUT", { avatarUrl: "/api/avatars/u-mike.jpg" }, { id: otherIdentity.userId });
    expect(res.status).toBe(404);
  });

  it("nets verification and assignment fee reversals out of helperEarnings", async () => {
    const parent = new TestHarness();
    const { householdId, userId: parentId } = await signInAndGetHousehold(parent);
    const db = getDb()!;
    const now = new Date().toISOString();

    const insert = (id: string, kind: string, points: number) =>
      db
        .prepare(
          `INSERT INTO points_ledger (id, household_id, user_id, kind, points, cycle, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?)`,
        )
        .run(id, householdId, parentId, kind, points, now);

    await insert("pl-ver", "verification", 3);
    await insert("pl-ver-rev", "verification_reversal", -3);
    await insert("pl-asgn", "assignment", 4);
    await insert("pl-asgn-rev", "assignment_reversal", -1);

    const res = await parent.invokeHandler("/api/profile/[id]", "GET", undefined, { id: parentId });
    expect(res.status).toBe(200);
    expect(res.body.helperEarnings).toBe(3);
  });
});
