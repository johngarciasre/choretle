/**
 * Setting or resetting a member's picture PIN.
 *
 * This is the parent flow behind HouseholdAccessPanel: add someone, then tap
 * four emoji to give them a PIN. It is also the screen that revokes every old
 * PIN session when the code changes, and it must never let one household set
 * another household's code.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./harness";
import { addHouseholdMember, signInAndGetHousehold } from "./fixtures";
import { verifyPin } from "@/lib/pin";
import { hashToken } from "@/lib/session";

const PIN = ["smile", "rocket", "star", "cat"];
const OTHER_PIN = ["dog", "moon", "pizza", "bike"];

async function membershipIdOf(userId: string, householdId: string): Promise<string> {
  const row = (await getDb()
    .prepare(`select id from memberships where user_id = ? and household_id = ?`)
    .get(userId, householdId)) as { id: string };
  return row.id;
}

async function pinHashOf(userId: string): Promise<{ pin_hash: string | null; pin_set_at: string | null }> {
  return (await getDb()
    .prepare(`select pin_hash, pin_set_at from users where id = ?`)
    .get(userId)) as { pin_hash: string | null; pin_set_at: string | null };
}

describe("POST /api/household/members/[userId]/pin", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("lets a parent set a child's PIN and revokes their old PIN sessions", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const childId = await addHouseholdMember(householdId, "child", "Emma");
    const membershipId = await membershipIdOf(childId, householdId);

    // An existing kid session/device that must stop working when the PIN changes.
    const oldSessionId = `sess-${randomUUID()}`;
    const now = new Date().toISOString();
    await getDb()
      .prepare(
        `insert into sessions (id, kind, membership_id, household_id, mode, token_hash, device_label,
                               created_at, last_seen_at, expires_at, revoked_at)
         values (?, 'kid', ?, ?, 'own', ?, 'test', ?, ?, ?, null)`,
      )
      .run(
        oldSessionId,
        membershipId,
        householdId,
        hashToken(`token-${randomUUID()}`),
        now,
        now,
        new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      );

    const res = await parent.invokeHandler(
      "/api/household/members/[userId]/pin",
      "POST",
      { pin: PIN },
      { userId: childId },
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

    const stored = await pinHashOf(childId);
    expect(stored.pin_hash).toBeTruthy();
    expect(stored.pin_set_at).toBeTruthy();
    expect(verifyPin(PIN, stored.pin_hash)).toBe(true);
    expect(verifyPin(OTHER_PIN, stored.pin_hash)).toBe(false);

    const session = (await getDb()
      .prepare(`select revoked_at from sessions where id = ?`)
      .get(oldSessionId)) as { revoked_at: string | null };
    expect(session.revoked_at).toBeTruthy();
  });

  it("rejects a missing or malformed PIN without touching the stored hash", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const childId = await addHouseholdMember(householdId, "child", "Emma");

    for (const body of [{}, { pin: ["smile"] }, { pin: ["not-an-emoji", "rocket", "star", "cat"] }]) {
      const res = await parent.invokeHandler(
        "/api/household/members/[userId]/pin",
        "POST",
        body,
        { userId: childId },
      );
      expect(res.status).toBe(400);
    }

    expect((await pinHashOf(childId)).pin_hash).toBeNull();
  });

  it("requires authentication", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const childId = await addHouseholdMember(householdId, "child", "Emma");

    const res = await new TestHarness().invokeHandler(
      "/api/household/members/[userId]/pin",
      "POST",
      { pin: PIN },
      { userId: childId },
    );

    expect(res.status).toBe(401);
    expect((await pinHashOf(childId)).pin_hash).toBeNull();
  });

  it("does not let a child set another member's PIN", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const actorId = await addHouseholdMember(householdId, "child", "Actor");
    const targetId = await addHouseholdMember(householdId, "child", "Target");

    const child = new TestHarness();
    const signedIn = await child.invokeHandler("/api/auth/signin", "POST", {
      email: `${actorId}@choretle.dev`,
      password: "test",
    });
    expect(signedIn.status).toBe(200);

    const res = await child.invokeHandler(
      "/api/household/members/[userId]/pin",
      "POST",
      { pin: PIN },
      { userId: targetId },
    );

    expect(res.status).toBe(403);
    expect((await pinHashOf(targetId)).pin_hash).toBeNull();
  });

  it("cannot set a PIN for a member of another household", async () => {
    const mine = new TestHarness();
    await signInAndGetHousehold(mine, "mine@choretle.dev");
    const theirs = new TestHarness();
    const { householdId: theirsId } = await signInAndGetHousehold(theirs, "theirs@choretle.dev");
    const theirChild = await addHouseholdMember(theirsId, "child", "Their Child");

    const res = await mine.invokeHandler(
      "/api/household/members/[userId]/pin",
      "POST",
      { pin: PIN },
      { userId: theirChild },
    );

    expect(res.status).toBe(404);
    expect((await pinHashOf(theirChild)).pin_hash).toBeNull();
  });

  it("requires the current PIN when an adult changes their own PIN", async () => {
    const parent = new TestHarness();
    const { userId } = await signInAndGetHousehold(parent);

    const first = await parent.invokeHandler(
      "/api/household/members/[userId]/pin",
      "POST",
      { pin: PIN },
      { userId },
    );
    expect(first.status).toBe(200);

    const missing = await parent.invokeHandler(
      "/api/household/members/[userId]/pin",
      "POST",
      { pin: OTHER_PIN },
      { userId },
    );
    expect(missing.status).toBe(403);

    const wrong = await parent.invokeHandler(
      "/api/household/members/[userId]/pin",
      "POST",
      { pin: OTHER_PIN, currentPin: ["apple", "apple", "apple", "apple"] },
      { userId },
    );
    expect(wrong.status).toBe(403);
    expect(verifyPin(PIN, (await pinHashOf(userId)).pin_hash)).toBe(true);

    const changed = await parent.invokeHandler(
      "/api/household/members/[userId]/pin",
      "POST",
      { pin: OTHER_PIN, currentPin: PIN },
      { userId },
    );
    expect(changed.status).toBe(200);
    expect(verifyPin(OTHER_PIN, (await pinHashOf(userId)).pin_hash)).toBe(true);
  });
});
