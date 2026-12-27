/**
 * The picker profile list (`GET /api/auth/profiles`).
 *
 * A picker tablet may only see the names, avatars and ids of people in its own
 * household who actually have a PIN. No emails, points, or other households.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./harness";
import { addHouseholdMember, signInAndGetHousehold } from "./fixtures";
import { hashPin } from "@/lib/pin";
import { hashToken } from "@/lib/session";

async function givePicker(harness: TestHarness, householdId: string): Promise<void> {
  const token = `token-${randomUUID()}`;
  await getDb()
    .prepare(
      `insert into sessions (id, kind, household_id, mode, token_hash, created_at, last_seen_at, expires_at)
       values (?, 'picker', ?, 'own', ?, now(), now(), now() + interval '30 days')`,
    )
    .run(`sess-${randomUUID()}`, householdId, hashToken(token));
  harness.getCookieJar().set("cs-device", token);
}

async function setPin(userId: string): Promise<void> {
  await getDb()
    .prepare(`update users set pin_hash = ?, pin_set_at = now() where id = ?`)
    .run(hashPin(["smile", "rocket", "star", "cat"]), userId);
}

describe("GET /api/auth/profiles", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("returns only PIN-holding members of the picker's own household", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const pinnedId = await addHouseholdMember(householdId, "child", "Emma");
    await addHouseholdMember(householdId, "child", "No PIN Yet");
    await setPin(pinnedId);
    await getDb().prepare(`update users set avatar_url = ? where id = ?`).run("https://example.test/emma.png", pinnedId);

    const other = new TestHarness();
    const { householdId: otherHouseholdId } = await signInAndGetHousehold(other, "other@choretle.dev");
    const otherPinned = await addHouseholdMember(otherHouseholdId, "child", "Outside");
    await setPin(otherPinned);

    const picker = new TestHarness();
    await givePicker(picker, householdId);

    const res = await picker.invokeHandler("/api/auth/profiles", "GET");

    expect(res.status).toBe(200);
    expect(res.body.household).toEqual({
      id: householdId,
      name: expect.any(String),
      theme: "coral",
    });
    expect(res.body.profiles).toEqual([
      { id: pinnedId, name: "Emma", avatarUrl: "https://example.test/emma.png" },
    ]);
    expect(Object.keys(res.body.profiles[0]).sort()).toEqual(["avatarUrl", "id", "name"]);
    expect(JSON.stringify(res.body.profiles)).not.toContain("choretle.dev");
    expect(res.headers["cache-control"] ?? "").toContain("no-store");
  });

  it("refuses a signed-in parent without a picker session", async () => {
    const parent = new TestHarness();
    await signInAndGetHousehold(parent);

    const res = await parent.invokeHandler("/api/auth/profiles", "GET");

    expect(res.status).toBe(401);
  });

  it("refuses an unauthenticated caller", async () => {
    const res = await new TestHarness().invokeHandler("/api/auth/profiles", "GET");
    expect(res.status).toBe(401);
  });
});
