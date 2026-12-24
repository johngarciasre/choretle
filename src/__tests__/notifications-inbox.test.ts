/**
 * P2 of the notifications plan: the inbox API.
 *
 * Driven through the real route handlers (`TestHarness`) against PGlite, with
 * inbox rows seeded by the real publisher so the copy path is exercised too.
 * The privacy cases are the point: every read and write is per-person (N6).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./integration/harness";
import { addHouseholdMember, signInAndGetHousehold } from "./integration/fixtures";
import { publishNotification } from "@/lib/notifications/notify";
import { hashToken } from "@/lib/session";

interface Identity {
  harness: TestHarness;
  userId: string;
  householdId: string;
}

async function identity(email: string): Promise<Identity> {
  const harness = new TestHarness();
  const { userId, householdId } = await signInAndGetHousehold(harness, email);
  return { harness, userId, householdId };
}

async function publishTo(
  householdId: string,
  userId: string,
  jobName: string,
  points = 5,
): Promise<void> {
  const result = await publishNotification({
    householdId,
    type: "job_auto_approved",
    payload: { jobId: `job-${randomUUID()}`, jobName, points, reason: "stale" },
    audience: { kind: "user", userId },
  });
  expect(result).toMatchObject({ published: true, recipients: 1 });
}

async function getInbox(target: Identity, query = ""): Promise<any> {
  const res = await target.harness.invokeHandler(`/api/notifications${query}`, "GET");
  expect(res.status).toBe(200);
  return res.body;
}

/** The newest notification row id for one recipient (seeded via the publisher). */
async function newestId(householdId: string, userId: string): Promise<string> {
  const row = (await getDb()
    .prepare(
      `SELECT id FROM notifications
        WHERE household_id = ? AND recipient_user_id = ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(householdId, userId)) as { id: string } | undefined;
  if (!row) throw new Error(`no notification for ${userId}`);
  return row.id;
}

/** Insert a PIN session row and give the harness its cookie (kid-auth pattern). */
async function giveSession(
  harness: TestHarness,
  options: {
    kind: "picker" | "kid" | "tablet_adult";
    householdId: string;
    membershipId?: string | null;
  },
): Promise<void> {
  const token = `token-${randomUUID()}`;
  const now = new Date().toISOString();
  await getDb()
    .prepare(
      `insert into sessions (id, kind, membership_id, household_id, mode, token_hash, device_label,
                             created_at, last_seen_at, expires_at, revoked_at)
       values (?, ?, ?, ?, 'own', ?, 'test', ?, ?, ?, null)`,
    )
    .run(
      `sess-${randomUUID()}`,
      options.kind,
      options.membershipId ?? null,
      options.householdId,
      hashToken(token),
      now,
      now,
      new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    );

  const cookie =
    options.kind === "picker" ? "cs-device" : options.kind === "tablet_adult" ? "cs-tablet" : "cs-kid";
  harness.getCookieJar().set(cookie, token);
}

async function membershipIdOf(userId: string, householdId: string): Promise<string> {
  const row = (await getDb()
    .prepare(`select id from memberships where user_id = ? and household_id = ?`)
    .get(userId, householdId)) as { id: string };
  return row.id;
}

function bodies(inbox: any): string[] {
  return (inbox.notifications as any[]).map((row) => row.body);
}

describe("notifications inbox API", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("never returns another person's rows in the same household", async () => {
    const alice = await identity("alice@notifications.test");
    const bobId = await addHouseholdMember(alice.householdId, "child", "Bob");

    await publishTo(alice.householdId, alice.userId, "Alice's chore");
    await publishTo(alice.householdId, bobId, "Bob's chore");

    const forAlice = await getInbox(alice);
    expect(forAlice.notifications).toHaveLength(1);
    expect(bodies(forAlice)[0]).toContain("Alice's chore");
    expect(JSON.stringify(forAlice)).not.toContain("Bob's chore");
    expect(forAlice.unreadCount).toBe(1);

    const bob: Identity = {
      harness: new TestHarness(),
      userId: bobId,
      householdId: alice.householdId,
    };
    await giveSession(bob.harness, {
      kind: "kid",
      householdId: alice.householdId,
      membershipId: await membershipIdOf(bobId, alice.householdId),
    });

    const forBob = await getInbox(bob);
    expect(forBob.notifications).toHaveLength(1);
    expect(bodies(forBob)[0]).toContain("Bob's chore");
    expect(forBob.unreadCount).toBe(1);
  });

  it("gives kid and tablet sessions only their own notifications", async () => {
    const parent = await identity("parent@notifications.test");
    const kidId = await addHouseholdMember(parent.householdId, "child", "Kid");
    const otherId = await addHouseholdMember(parent.householdId, "child", "Other");

    await publishTo(parent.householdId, kidId, "Kid's chore");
    await publishTo(parent.householdId, parent.userId, "Tablet chore");
    await publishTo(parent.householdId, otherId, "Other's chore");

    const kid = new TestHarness();
    await giveSession(kid, {
      kind: "kid",
      householdId: parent.householdId,
      membershipId: await membershipIdOf(kidId, parent.householdId),
    });
    const kidInbox = await getInbox({
      harness: kid,
      userId: kidId,
      householdId: parent.householdId,
    });
    expect(bodies(kidInbox)).toHaveLength(1);
    expect(bodies(kidInbox)[0]).toContain("Kid's chore");

    const tablet = new TestHarness();
    await giveSession(tablet, {
      kind: "tablet_adult",
      householdId: parent.householdId,
      membershipId: await membershipIdOf(parent.userId, parent.householdId),
    });
    const tabletInbox = await getInbox({
      harness: tablet,
      userId: parent.userId,
      householdId: parent.householdId,
    });
    expect(bodies(tabletInbox)).toHaveLength(1);
    expect(bodies(tabletInbox)[0]).toContain("Tablet chore");
  });

  it("returns 401 to a picker session on both GET and POST", async () => {
    const parent = await identity("picker-parent@notifications.test");
    const picker = new TestHarness();
    await giveSession(picker, { kind: "picker", householdId: parent.householdId });

    expect((await picker.invokeHandler("/api/notifications", "GET")).status).toBe(401);
    expect(
      (await picker.invokeHandler("/api/notifications", "POST", { markAllRead: true })).status,
    ).toBe(401);
  });

  it("marks one only for the caller", async () => {
    const alice = await identity("mark-one-alice@notifications.test");
    const bobId = await addHouseholdMember(alice.householdId, "child", "Bob");
    await publishTo(alice.householdId, alice.userId, "Alice's chore");
    await publishTo(alice.householdId, bobId, "Bob's chore");

    const aliceId = await newestId(alice.householdId, alice.userId);
    const bobIdValue = await newestId(alice.householdId, bobId);

    const res = await alice.harness.invokeHandler("/api/notifications", "POST", {
      ids: [aliceId, bobIdValue],
    });
    expect(res.status).toBe(200);
    // Bob's id is another person's row: it matches nothing.
    expect(res.body.updated).toBe(1);

    expect((await getInbox(alice)).unreadCount).toBe(0);
    const aliceRow = (await getInbox(alice)).notifications[0];
    expect(aliceRow.readAt).toEqual(expect.any(String));

    const bob: Identity = {
      harness: new TestHarness(),
      userId: bobId,
      householdId: alice.householdId,
    };
    await giveSession(bob.harness, {
      kind: "kid",
      householdId: alice.householdId,
      membershipId: await membershipIdOf(bobId, alice.householdId),
    });
    const bobInbox = await getInbox(bob);
    expect(bobInbox.unreadCount).toBe(1);
    expect(bobInbox.notifications[0].readAt).toBeNull();
  });

  it("marks all only for the caller", async () => {
    const alice = await identity("mark-all-alice@notifications.test");
    const bobId = await addHouseholdMember(alice.householdId, "child", "Bob");
    await publishTo(alice.householdId, alice.userId, "Alice one");
    await publishTo(alice.householdId, alice.userId, "Alice two");
    await publishTo(alice.householdId, bobId, "Bob's chore");

    const res = await alice.harness.invokeHandler("/api/notifications", "POST", {
      markAllRead: true,
    });
    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(2);

    expect((await getInbox(alice)).unreadCount).toBe(0);

    const bob: Identity = {
      harness: new TestHarness(),
      userId: bobId,
      householdId: alice.householdId,
    };
    await giveSession(bob.harness, {
      kind: "kid",
      householdId: alice.householdId,
      membershipId: await membershipIdOf(bobId, alice.householdId),
    });
    expect((await getInbox(bob)).unreadCount).toBe(1);
  });

  it("moves unreadCount across GET, POST and GET, and unreadOnly filters read rows", async () => {
    const alice = await identity("counts@notifications.test");
    await publishTo(alice.householdId, alice.userId, "First");
    await publishTo(alice.householdId, alice.userId, "Second");

    const before = await getInbox(alice);
    expect(before.unreadCount).toBe(2);
    expect(before.notifications).toHaveLength(2);

    const firstId = await newestId(alice.householdId, alice.userId);
    expect(
      (await alice.harness.invokeHandler("/api/notifications", "POST", { ids: [firstId] })).status,
    ).toBe(200);

    const between = await getInbox(alice);
    expect(between.unreadCount).toBe(1);
    expect(between.notifications).toHaveLength(2);

    const unreadOnly = await getInbox(alice, "?unreadOnly=true");
    expect(unreadOnly.notifications).toHaveLength(1);
    expect(unreadOnly.notifications[0].readAt).toBeNull();

    await alice.harness.invokeHandler("/api/notifications", "POST", { markAllRead: true });
    const after = await getInbox(alice);
    expect(after.unreadCount).toBe(0);
    expect((await getInbox(alice, "?unreadOnly=true")).notifications).toEqual([]);
  });

  it("never returns a second household's notifications", async () => {
    const alice = await identity("cross-a@notifications.test");
    const other = await identity("cross-b@notifications.test");

    await publishTo(alice.householdId, alice.userId, "Alice's chore");
    await publishTo(other.householdId, other.userId, "Other household chore");

    const forAlice = await getInbox(alice);
    expect(forAlice.notifications).toHaveLength(1);
    expect(bodies(forAlice)[0]).toContain("Alice's chore");
    expect(JSON.stringify(forAlice)).not.toContain("Other household chore");
  });

  it("returns rendered strings and JSON-safe timestamps", async () => {
    const alice = await identity("shape@notifications.test");
    await publishNotification({
      householdId: alice.householdId,
      type: "job_auto_approved",
      payload: { jobId: "job-42", jobName: "Wash the dishes", points: 3, reason: "stale" },
      audience: { kind: "user", userId: alice.userId },
    });

    const inbox = await getInbox(alice);
    expect(inbox.notifications).toHaveLength(1);
    const row = inbox.notifications[0];
    expect(row).toMatchObject({
      type: "job_auto_approved",
      title: "Chore approved!",
      href: "/jobs/job-42",
      readAt: null,
    });
    expect(row.body).toContain("Wash the dishes");
    expect(row.body).toContain("3 points");
    expect(typeof row.createdAt).toBe("string");

    const id = await newestId(alice.householdId, alice.userId);
    await alice.harness.invokeHandler("/api/notifications", "POST", { ids: [id] });
    const after = (await getInbox(alice)).notifications[0];
    expect(typeof after.readAt).toBe("string");
  });

  it("renders a generic entry for an unknown stored type instead of failing", async () => {
    const alice = await identity("unknown-type@notifications.test");
    const db = getDb();
    const eventId = `nev-${randomUUID()}`;
    await db
      .prepare(
        `INSERT INTO notification_events (id, household_id, type, payload)
         VALUES (?, ?, 'future_type', '{}'::jsonb)`,
      )
      .run(eventId, alice.householdId);
    await db
      .prepare(
        `INSERT INTO notifications (id, event_id, household_id, recipient_user_id)
         VALUES (?, ?, ?, ?)`,
      )
      .run(`ntf-${randomUUID()}`, eventId, alice.householdId, alice.userId);

    const inbox = await getInbox(alice);
    expect(inbox.notifications).toHaveLength(1);
    expect(inbox.notifications[0]).toMatchObject({
      type: "future_type",
      title: "Notification",
      body: "",
      href: "/notifications",
      readAt: null,
    });
  });

  it("rejects a POST with neither ids nor markAllRead", async () => {
    const alice = await identity("validation@notifications.test");

    const empty = await alice.harness.invokeHandler("/api/notifications", "POST", {});
    expect(empty.status).toBe(400);

    const emptyIds = await alice.harness.invokeHandler("/api/notifications", "POST", { ids: [] });
    expect(emptyIds.status).toBe(400);

    const badIds = await alice.harness.invokeHandler("/api/notifications", "POST", {
      ids: [123],
    });
    expect(badIds.status).toBe(400);
  });

  it("refuses an oversized ids array instead of building an unbounded IN (...)", async () => {
    const alice = await identity("too-many-ids@notifications.test");

    // Each id becomes a bind parameter in one statement; the cap keeps a single
    // request from turning into an arbitrarily wide query.
    const oversized = Array.from({ length: 501 }, (_, i) => `nope-${i}`);
    const res = await alice.harness.invokeHandler("/api/notifications", "POST", { ids: oversized });
    expect(res.status).toBe(400);

    // The limit itself still works.
    const atLimit = await alice.harness.invokeHandler("/api/notifications", "POST", {
      ids: oversized.slice(0, 500),
    });
    expect(atLimit.status).toBe(200);
  });
});
