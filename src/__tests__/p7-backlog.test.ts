/**
 * P7 (§10, §11, D6, D10, D13): the backlog split on every surface, no completion
 * rate for a non-leader, and `restricted_board_scope`.
 *
 * The split is server-side, so these cases go through the real route handlers.
 * The household's zone is pinned per test and the due dates are built from
 * `todayIn(zone)` / `addDaysToLocalDate`, never from the machine's clock: that is
 * what lets the same assertions hold under `TZ=Asia/Tokyo`.
 *
 * A "restricted session" is a PIN session (`kind = 'kid'` / `'tablet_adult'`),
 * because that is what `isRestrictedSession()` asks. A dev sign-in with a child's
 * email is an *adult* session with less authority — a different axis (D27).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./integration/harness";
import { addHouseholdMember, createListFixture, signInAndGetHousehold } from "./integration/fixtures";
import { hashToken } from "@/lib/session";
import { addDaysToLocalDate, todayIn } from "@/lib/schedule";

const TZ = "America/New_York";

const today = () => todayIn(TZ);
const yesterday = () => addDaysToLocalDate(todayIn(TZ), -1);
const tomorrow = () => addDaysToLocalDate(todayIn(TZ), 1);

async function setHousehold(
  householdId: string,
  patch: { timezone?: string; scope?: "own" | "household" },
): Promise<void> {
  if (patch.timezone) {
    await getDb().prepare(`UPDATE households SET timezone = ? WHERE id = ?`).run(patch.timezone, householdId);
  }
  if (patch.scope) {
    await getDb()
      .prepare(`UPDATE households SET restricted_board_scope = ? WHERE id = ?`)
      .run(patch.scope, householdId);
  }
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
       VALUES (?, ?, ?, ?, 'own', ?, 'p7-test', ?, ?, ?, NULL)`,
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

async function createJob(
  harness: TestHarness,
  listId: string,
  name: string,
  assignedTo: string | null,
  dueDay: string,
): Promise<string> {
  const res = await harness.invokeHandler("/api/jobs", "POST", {
    listId,
    name,
    points: 5,
    ...(assignedTo ? { assignedTo } : {}),
    dueDate: `${dueDay}T00:00:00.000Z`,
  });
  expect(res.status, `POST /api/jobs ${name}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.id as string;
}

async function setStatus(jobId: string, status: string): Promise<void> {
  await getDb().prepare(`UPDATE jobs SET status = ? WHERE id = ?`).run(status, jobId);
}

/** Every key in a payload that looks like a completion rate, at any depth. */
function rateKeys(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((item, i) => rateKeys(item, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
    ...(/rate|percent|pct/i.test(key) ? [`${path}.${key}`] : []),
    ...rateKeys(child, `${path}.${key}`),
  ]);
}

describe("P7 backlog split", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("separates today's work from the backlog on all four surfaces, and never lists lost work", async () => {
    const parent = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(parent);
    await setHousehold(householdId, { timezone: TZ });
    const listId = await createListFixture(householdId);

    const older = await createJob(parent, listId, "Dishes", userId, yesterday());
    const todays = await createJob(parent, listId, "Bins", userId, today());
    const expired = await createJob(parent, listId, "Trash", userId, yesterday());
    await setStatus(expired, "lost");

    const kanban = await parent.invokeHandler("/api/jobs/kanban", "GET");
    expect(kanban.status).toBe(200);
    expect(kanban.body.jobs.map((j: any) => j.id)).toEqual([todays]);
    expect(kanban.body.backlog.jobs.map((j: any) => j.id)).toEqual([older]);
    expect(kanban.body.backlog.counts).toEqual({ todo: 1, doing: 0, under_review: 0, total: 1 });
    expect(JSON.stringify(kanban.body)).not.toContain(expired);

    // The profile of the same person splits its open work the same way.
    const profile = await parent.invokeHandler("/api/profile/[id]", "GET", undefined, { id: userId });
    expect(profile.status).toBe(200);
    expect(profile.body.jobs.map((j: any) => j.id)).toEqual([todays]);
    expect(profile.body.backlog.jobs.map((j: any) => j.id)).toEqual([older]);
    expect(profile.body.backlog.counts.total).toBe(1);
  });

  it("counts submitted work in the header but keeps it on the board", async () => {
    const parent = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(parent);
    await setHousehold(householdId, { timezone: TZ });
    const listId = await createListFixture(householdId);

    const overdue = await createJob(parent, listId, "Dishes", userId, yesterday());
    const inProgress = await createJob(parent, listId, "Hoover", userId, yesterday());
    const submitted = await createJob(parent, listId, "Bins", userId, yesterday());
    await setStatus(inProgress, "doing");
    await setStatus(submitted, "under_review");

    const kanban = await parent.invokeHandler("/api/jobs/kanban", "GET");
    expect(kanban.body.backlog.counts).toEqual({ todo: 1, doing: 1, under_review: 1, total: 3 });
    // Only actionable work is listed; the submitted chore stays on the board
    // where the person who handed it in can still see it.
    expect(kanban.body.backlog.jobs.map((j: any) => j.id).sort()).toEqual([overdue, inProgress].sort());
    expect(kanban.body.jobs.map((j: any) => j.id)).toEqual([submitted]);
  });

  it("does not backlog work due later today or undated one-off chores", async () => {
    const parent = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(parent);
    await setHousehold(householdId, { timezone: TZ });
    const listId = await createListFixture(householdId);

    const later = await createJob(parent, listId, "Tomorrow", userId, tomorrow());
    const undated = await parent.invokeHandler("/api/jobs", "POST", {
      name: "Someday",
      points: 1,
      assignedTo: userId,
    });
    expect(undated.status).toBe(200);

    const kanban = await parent.invokeHandler("/api/jobs/kanban", "GET");
    expect(kanban.body.backlog.jobs).toEqual([]);
    expect(kanban.body.backlog.counts.total).toBe(0);
    expect(kanban.body.jobs.map((j: any) => j.id).sort()).toEqual([later, undated.body.id].sort());
  });

  it("splits the non-leader dashboard block instead of showing one pile", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    await setHousehold(householdId, { timezone: TZ });
    const kidId = await addHouseholdMember(householdId, "child", "Robin");
    const listId = await createListFixture(householdId);

    const older = await createJob(parent, listId, "Dishes", kidId, yesterday());
    const todays = await createJob(parent, listId, "Bins", kidId, today());

    const kid = new TestHarness();
    await giveRestrictedSession(kid, householdId, kidId);

    const dashboard = await kid.invokeHandler("/api/dashboard", "GET");
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.kid.outstandingJobs.map((j: any) => j.id)).toEqual([todays]);
    expect(dashboard.body.kid.backlog.jobs.map((j: any) => j.id)).toEqual([older]);
    expect(dashboard.body.kid.backlog.counts.total).toBe(1);
  });
});

describe("P7 non-leader payloads carry no completion rate (D10)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("sends a restricted session points and counts, and a leader the numbers behind its rate", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    await setHousehold(householdId, { timezone: TZ });
    const kidId = await addHouseholdMember(householdId, "child", "Robin");
    const listId = await createListFixture(householdId);
    await createJob(parent, listId, "Dishes", kidId, today());

    const kid = new TestHarness();
    await giveRestrictedSession(kid, householdId, kidId);

    const board = await kid.invokeHandler("/api/jobs/kanban", "GET");
    expect(board.status).toBe(200);
    expect(Object.keys(board.body.stats).sort()).toEqual(["points_total", "weekly_done"]);
    expect(rateKeys(board.body)).toEqual([]);

    const kidDashboard = await kid.invokeHandler("/api/dashboard", "GET");
    expect(rateKeys(kidDashboard.body)).toEqual([]);

    // The leader's dashboard keeps every number it had: the rate is computable
    // from these two counts, which is where it came from before P7 too.
    const leaderDashboard = await parent.invokeHandler("/api/dashboard", "GET");
    const list = leaderDashboard.body.parent.activeLists[0];
    expect(list).toBeTruthy();
    expect(typeof list.done_count).toBe("number");
    expect(typeof list.total_jobs).toBe("number");
  });

  it("withholds the per-day done/total rate from a restricted profile reader", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const kidId = await addHouseholdMember(householdId, "child", "Robin");

    const kid = new TestHarness();
    await giveRestrictedSession(kid, householdId, kidId);

    const asKid = await kid.invokeHandler("/api/profile/[id]", "GET", undefined, { id: kidId });
    expect(asKid.status).toBe(200);
    expect(asKid.body.dailyStats).toEqual([]);

    const asLeader = await parent.invokeHandler("/api/profile/[id]", "GET", undefined, { id: kidId });
    expect(asLeader.status).toBe(200);
    expect(asLeader.body.dailyStats).toHaveLength(7);
  });
});

describe("P7 restricted_board_scope (D13)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  /** Two children with a chore each, a pool chore, and a restricted session for one of them. */
  async function boardWithTwoChildren() {
    const parent = new TestHarness();
    const { householdId, userId: parentId } = await signInAndGetHousehold(parent);
    await setHousehold(householdId, { timezone: TZ });
    const aliceId = await addHouseholdMember(householdId, "child", "Alice");
    const bobId = await addHouseholdMember(householdId, "child", "Bob");
    const listId = await createListFixture(householdId);

    const aliceJob = await createJob(parent, listId, "Feed the cat", aliceId, today());
    const bobJob = await createJob(parent, listId, "Hoover", bobId, tomorrow());
    const poolJob = await createJob(parent, listId, "Wash the dog", null, tomorrow());

    const alice = new TestHarness();
    await giveRestrictedSession(alice, householdId, aliceId);
    return { parent, parentId, householdId, alice, aliceId, bobId, aliceJob, bobJob, poolJob };
  }

  it("keeps a restricted session on its own work by default", async () => {
    const { alice, aliceJob, poolJob } = await boardWithTwoChildren();

    const board = await alice.invokeHandler("/api/jobs/kanban", "GET");
    expect(board.status).toBe(200);
    expect(board.body.jobs.map((j: any) => j.id)).toEqual([aliceJob]);
    // The grab pool belongs to nobody, so "own work only" cannot hide it.
    expect(board.body.available.map((j: any) => j.id)).toContain(poolJob);
  });

  it("widens the kanban to the household when the setting says so", async () => {
    const { alice, householdId, aliceJob, bobJob, poolJob } = await boardWithTwoChildren();
    await setHousehold(householdId, { scope: "household" });

    const board = await alice.invokeHandler("/api/jobs/kanban", "GET");
    expect(board.body.jobs.map((j: any) => j.id).sort()).toEqual([aliceJob, bobJob].sort());
    expect(board.body.available.map((j: any) => j.id)).toContain(poolJob);
    // Points and wins stay personal even on a shared board.
    expect(board.body.stats).toMatchObject({ points_total: 0 });
  });

  it("gates GET /api/jobs on the same board scope as the detail route", async () => {
    const { alice, householdId, aliceJob, bobJob, poolJob } = await boardWithTwoChildren();
    const listId = (await getDb().prepare(`SELECT list_id FROM jobs WHERE id = ?`).get(bobJob)) as any;

    const ownList = await alice.invokeHandler(`/api/jobs?listId=${listId.list_id}`, "GET");
    expect(ownList.status).toBe(200);
    expect(ownList.body.map((j: any) => j.id).sort()).toEqual([aliceJob, poolJob].sort());
    expect(ownList.body.map((j: any) => j.id)).not.toContain(bobJob);

    const ownAll = await alice.invokeHandler("/api/jobs", "GET");
    expect(ownAll.status).toBe(200);
    expect(ownAll.body.map((j: any) => j.id).sort()).toEqual([aliceJob, poolJob].sort());

    await setHousehold(householdId, { scope: "household" });
    const sharedList = await alice.invokeHandler(`/api/jobs?listId=${listId.list_id}`, "GET");
    expect(sharedList.body.map((j: any) => j.id).sort()).toEqual([aliceJob, bobJob, poolJob].sort());
    const sharedAll = await alice.invokeHandler("/api/jobs", "GET");
    expect(sharedAll.body.map((j: any) => j.id).sort()).toEqual([aliceJob, bobJob, poolJob].sort());
  });

  it("widens the restricted dashboard block too", async () => {
    const { alice, householdId, aliceJob, bobJob } = await boardWithTwoChildren();

    const own = await alice.invokeHandler("/api/dashboard", "GET");
    expect(own.body.kid.outstandingJobs.map((j: any) => j.id)).toEqual([aliceJob]);

    await setHousehold(householdId, { scope: "household" });
    const shared = await alice.invokeHandler("/api/dashboard", "GET");
    expect(shared.body.kid.outstandingJobs.map((j: any) => j.id).sort()).toEqual([aliceJob, bobJob].sort());
  });

  it("keeps a restricted session off another member's profile until the board is shared", async () => {
    const { parent, householdId, alice, aliceId, bobId } = await boardWithTwoChildren();

    const ownProfile = await alice.invokeHandler("/api/profile/[id]", "GET", undefined, { id: aliceId });
    expect(ownProfile.status).toBe(200);

    const peerProfile = await alice.invokeHandler("/api/profile/[id]", "GET", undefined, { id: bobId });
    expect(peerProfile.status).toBe(403);

    await setHousehold(householdId, { scope: "household" });
    const sharedProfile = await alice.invokeHandler("/api/profile/[id]", "GET", undefined, { id: bobId });
    expect(sharedProfile.status).toBe(200);

    // A leader reads any member's profile either way.
    const leaderView = await parent.invokeHandler("/api/profile/[id]", "GET", undefined, { id: bobId });
    expect(leaderView.status).toBe(200);
  });

  it("does not change a non-restricted session's board, whatever the setting", async () => {
    const { parent, parentId, householdId, aliceJob, bobJob } = await boardWithTwoChildren();
    const ownJob = await createJob(
      parent,
      await createListFixture(householdId),
      "My own chore",
      parentId,
      today(),
    );

    await setHousehold(householdId, { scope: "household" });
    const board = await parent.invokeHandler("/api/jobs/kanban", "GET");
    expect(board.body.jobs.map((j: any) => j.id)).toEqual([ownJob]);
    expect(board.body.jobs.map((j: any) => j.id)).not.toContain(aliceJob);
    expect(board.body.jobs.map((j: any) => j.id)).not.toContain(bobJob);
  });

  it("lets a leader turn the setting on, and refuses anyone else", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const kidId = await addHouseholdMember(householdId, "child", "Robin");

    const on = await parent.invokeHandler("/api/household/[householdId]", "PUT", {
      restrictedBoardScope: "household",
    }, { householdId });
    expect(on.status).toBe(200);
    expect(on.body.restrictedBoardScope).toBe("household");

    const invalid = await parent.invokeHandler("/api/household/[householdId]", "PUT", {
      restrictedBoardScope: "everyone",
    }, { householdId });
    expect(invalid.status).toBe(400);

    const kid = new TestHarness();
    await giveRestrictedSession(kid, householdId, kidId);
    const refused = await kid.invokeHandler("/api/household/[householdId]", "PUT", {
      restrictedBoardScope: "household",
    }, { householdId });
    expect(refused.status).toBe(403);

    const readBack = await parent.invokeHandler("/api/household/[householdId]", "GET", undefined, { householdId });
    expect(readBack.body.restrictedBoardScope).toBe("household");
  });
});

/**
 * Review findings for P7. Both are cases where the phase's own rule was
 * bypassed by a branch written on the wrong axis.
 */
describe("authority is the credential's axis, not the role string", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("a PIN session on a `parent` membership gets the restricted payload, with no rate", async () => {
    // `tablet_adult` is how a shared tablet signs in, and the membership behind it
    // can be a parent's. Gating the kid block on `role === "child"` handed that
    // session the leader payload: the whole household, every member's name, and a
    // completion percentage (D10, D13, D26).
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await setHousehold(householdId, { timezone: "UTC" });
    await setHousehold(householdId, { scope: "own" });
    const listId = await createListFixture(householdId);
    await createJob(harness, listId, "Mine", userId, todayIn("UTC"));

    // A fresh harness: `verifyAuth` resolves an adult dev cookie before any PIN
    // cookie, so the restricted session has to be the only identity on the request.
    const restricted = new TestHarness();
    await giveRestrictedSession(restricted, householdId, userId, "tablet_adult");

    const res = await restricted.invokeHandler("/api/dashboard", "GET");
    expect(res.status).toBe(200);
    expect(res.body.kid).not.toBeNull();
    expect(rateKeys(res.body)).toEqual([]);
    // The leader payload must not reach them at all — not even alongside the kid
    // block, which is where the household's lists and names were leaking from.
    expect(res.body.parent).toBeNull();
  });
});

describe("a shared board's cards are openable", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("lets a restricted session read another member's job when the household shares its board", async () => {
    const harness = new TestHarness();
    const { householdId, userId: leader } = await signInAndGetHousehold(harness);
    await setHousehold(householdId, { timezone: "UTC" });
    const kidId = await addHouseholdMember(householdId, "child", "Kid");
    const listId = await createListFixture(householdId);

    // Leader's chore, due today: it is on the shared board, so its card must open.
    const leaderJob = await createJob(harness, listId, "Leader chore", leader, todayIn("UTC"));

    await setHousehold(householdId, { scope: "household" });
    const kid = new TestHarness();
    await giveRestrictedSession(kid, householdId, kidId);

    const board = await kid.invokeHandler("/api/jobs/kanban", "GET");
    expect(board.body.jobs.map((j: any) => j.id)).toContain(leaderJob);
    // A shared board has to say whose chore is whose.
    expect(board.body.jobs.find((j: any) => j.id === leaderJob).assignee_name).toBeTruthy();

    const detail = await kid.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId: leaderJob });
    expect(detail.status).toBe(200);

    // Reading is shared; finishing someone else's chore is not.
    const close = await kid.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId: leaderJob });
    expect(close.status).toBe(404);

    // And on `own` the same read is still refused.
    await setHousehold(householdId, { scope: "own" });
    const hidden = await kid.invokeHandler("/api/jobs/[jobId]", "GET", undefined, { jobId: leaderJob });
    expect(hidden.status).toBe(404);
  });
});
