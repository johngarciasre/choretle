/**
 * P4 integration: coupon wallet reads and redemption through the real handlers
 * (seasons & awards plan S9). Coupons are seeded directly with pinned rows;
 * nothing reads the machine clock.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { getDb, resetDb } from "@/db";
import { hashToken } from "@/lib/session";
import { TestHarness } from "./harness";
import {
  addHouseholdMember,
  signInAndGetHousehold,
  signInAsChild,
} from "./fixtures";

interface SeedCoupon {
  id?: string;
  kind?: string;
  label?: string;
  periodId?: string | null;
  usedAt?: string | null;
  usedBy?: string | null;
}

async function seedCoupon(
  householdId: string,
  userId: string,
  options: SeedCoupon = {},
): Promise<string> {
  const id = options.id ?? `cp-${randomUUID()}`;
  await getDb()!
    .prepare(
      `INSERT INTO coupons (id, household_id, user_id, period_id, kind, label, used_at, used_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      householdId,
      userId,
      options.periodId ?? null,
      options.kind ?? "unicorn_time",
      options.label ?? "30-minute Unicorn Time",
      options.usedAt ?? null,
      options.usedBy ?? null,
    );
  return id;
}

async function couponRow(id: string): Promise<{
  used_at: string | null;
  used_by: string | null;
}> {
  return (await getDb()!
    .prepare(`SELECT used_at, used_by FROM coupons WHERE id = ?`)
    .get(id)) as { used_at: string | null; used_by: string | null };
}

async function userName(userId: string): Promise<string> {
  const row = (await getDb()!
    .prepare(`SELECT name FROM users WHERE id = ?`)
    .get(userId)) as { name: string };
  return row.name;
}

async function seedPeriod(
  householdId: string,
  id: string,
  seasonIndex: number,
): Promise<string> {
  await getDb()!
    .prepare(
      `INSERT INTO award_periods (id, household_id, season_index, starts_on, ends_on, closed_at)
       VALUES (?, ?, ?, '2026-01-01', '2026-01-14', '2026-01-15T00:00:00.000Z')`,
    )
    .run(id, householdId, seasonIndex);
  return id;
}

/** Insert a PIN session row and hand the harness its cookie. */
async function giveKidSession(
  harness: TestHarness,
  householdId: string,
  userId: string,
): Promise<void> {
  const membership = (await getDb()
    .prepare(`SELECT id FROM memberships WHERE user_id = ? AND household_id = ?`)
    .get(userId, householdId)) as { id: string };
  const token = `token-${randomUUID()}`;
  const now = new Date();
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
      now.toISOString(),
      now.toISOString(),
      new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
    );
  harness.getCookieJar().set("cs-kid", token);
}

function wallet(harness: TestHarness, userId?: string) {
  const path = userId ? `/api/coupons?userId=${userId}` : "/api/coupons";
  return harness.invokeHandler(path, "GET");
}

function redeem(harness: TestHarness, id: string, body?: unknown) {
  return harness.invokeHandler("/api/coupons/[id]/redeem", "POST", body ?? {}, { id });
}

beforeEach(async () => {
  await resetDb();
});

describe("GET /api/coupons", () => {
  it("is 401 without a session", async () => {
    expect((await wallet(new TestHarness())).status).toBe(401);
  });

  it("returns the caller's own coupons, unused first", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const used = await seedCoupon(householdId, userId, {
      label: "Used one",
      usedAt: "2026-01-02T00:00:00.000Z",
      usedBy: userId,
    });
    const fresh = await seedCoupon(householdId, userId, { label: "Fresh one" });

    const res = await wallet(harness);
    expect(res.status).toBe(200);
    expect(res.body.coupons.map((row: any) => row.id)).toEqual([fresh, used]);
    const usedRow = res.body.coupons.find((row: any) => row.id === used);
    expect(usedRow.usedAt).toBe("2026-01-02T00:00:00.000Z");
    expect(usedRow.usedBy).toBe(userId);
    expect(usedRow.usedByName).toBe(await userName(userId));
  });

  it("orders unused before used and same-status rows by season descending", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await seedPeriod(householdId, "ap-season-1", 1);
    await seedPeriod(householdId, "ap-season-2", 2);
    await seedPeriod(householdId, "ap-season-3", 3);

    const oldUsed = await seedCoupon(householdId, userId, {
      label: "Old used",
      periodId: "ap-season-1",
      usedAt: "2026-01-16T00:00:00.000Z",
      usedBy: userId,
    });
    const newUnused = await seedCoupon(householdId, userId, {
      label: "New fresh",
      periodId: "ap-season-2",
    });
    const newUsed = await seedCoupon(householdId, userId, {
      label: "New used",
      periodId: "ap-season-3",
      usedAt: "2026-01-30T00:00:00.000Z",
      usedBy: userId,
    });

    const res = await wallet(harness);
    expect(res.status).toBe(200);
    expect(res.body.coupons.map((row: any) => row.id)).toEqual([newUnused, newUsed, oldUsed]);
  });

  it("lets a leader read another member's wallet", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const childId = await addHouseholdMember(householdId, "child", "Coupon Kid");
    const id = await seedCoupon(householdId, childId);

    const res = await wallet(harness, childId);
    expect(res.status).toBe(200);
    expect(res.body.coupons.map((row: any) => row.id)).toEqual([id]);
  });

  it("forbids another non-leader member", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await seedCoupon(householdId, userId);

    const child = await signInAsChild(householdId, "Sibling");
    const res = await wallet(child.harness, userId);
    expect(res.status).toBe(403);
    expect(res.body.error).toContain("own coupons");
  });

  it("lets a restricted kid session see its own wallet but not another member's", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const kidId = await addHouseholdMember(householdId, "child", "Wallet Kid");
    const own = await seedCoupon(householdId, kidId);
    await seedCoupon(householdId, userId);

    const kid = new TestHarness();
    await giveKidSession(kid, householdId, kidId);

    const ownRes = await wallet(kid);
    expect(ownRes.status).toBe(200);
    expect(ownRes.body.coupons.map((row: any) => row.id)).toEqual([own]);

    const other = await wallet(kid, userId);
    expect(other.status).toBe(403);
    expect(other.body.error).toBe("You can only view your own coupons");
  });
});

describe("POST /api/coupons/[id]/redeem", () => {
  it("is 401 without a session", async () => {
    expect((await redeem(new TestHarness(), "cp-anything")).status).toBe(401);
  });

  it("lets the holder redeem, recording used_at and used_by", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const id = await seedCoupon(householdId, userId);

    const res = await redeem(harness, id, { action: "redeem" });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.coupon).toMatchObject({ id, usedBy: userId, action: "redeem" });
    expect(res.body.coupon.usedAt).toBeTruthy();

    const row = await couponRow(id);
    expect(row.used_at).toBeTruthy();
    expect(row.used_by).toBe(userId);

    const walletRes = await wallet(harness);
    const redeemed = walletRes.body.coupons.find((row: any) => row.id === id);
    expect(redeemed.usedByName).toBe(await userName(userId));
  });

  it("is 409 on a second redemption", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const id = await seedCoupon(householdId, userId);

    expect((await redeem(harness, id)).status).toBe(200);
    const again = await redeem(harness, id);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("This coupon has already been used");
  });

  it("lets a leader void another member's coupon, recording the leader", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const childId = await addHouseholdMember(householdId, "child", "Voided Kid");
    const id = await seedCoupon(householdId, childId);

    const res = await redeem(harness, id, { action: "void" });
    expect(res.status).toBe(200);
    expect(res.body.coupon).toMatchObject({ id, usedBy: userId, action: "void" });

    const row = await couponRow(id);
    expect(row.used_at).toBeTruthy();
    expect(row.used_by).toBe(userId);

    const walletRes = await wallet(harness, childId);
    const voided = walletRes.body.coupons.find((row: any) => row.id === id);
    expect(voided.usedByName).toBe(await userName(userId));
  });

  it("lets a restricted kid holder redeem its own coupon", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const kidId = await addHouseholdMember(householdId, "child", "Redeeming Kid");
    const id = await seedCoupon(householdId, kidId);

    const kid = new TestHarness();
    await giveKidSession(kid, householdId, kidId);

    const res = await redeem(kid, id);
    expect(res.status).toBe(200);
    expect((await couponRow(id)).used_by).toBe(kidId);
  });

  it("forbids another member who is neither holder nor leader", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const id = await seedCoupon(householdId, userId);

    const child = await signInAsChild(householdId, "Not My Coupon");
    const res = await redeem(child.harness, id);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("You can only redeem your own coupons");
  });

  it("rejects an unknown action", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const id = await seedCoupon(householdId, userId);

    const res = await redeem(harness, id, { action: "burn" });
    expect(res.status).toBe(400);
  });

  it("is 404 for an unknown coupon and another household's coupon", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    expect((await redeem(harness, "cp-does-not-exist")).status).toBe(404);

    const other = new TestHarness();
    const { householdId: otherHouseholdId, userId: otherUserId } =
      await signInAndGetHousehold(other, "other-coupons@choretle.dev");
    const foreign = await seedCoupon(otherHouseholdId, otherUserId);

    expect((await redeem(harness, foreign)).status).toBe(404);
  });
});
