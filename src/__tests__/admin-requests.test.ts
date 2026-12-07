/**
 * `GET /api/admin/requests` auth gates (observability P2, O16 / amendment A3).
 *
 * The handler is the authority: it re-verifies the signed `superadmin-session`
 * cookie itself, so these cases pin 401 (no credential), 403 (tampered / wrong
 * role) and 400 (neither or both query params) — not assumed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./integration/harness";
import {
  signSuperadminSession,
  type SuperadminSession,
} from "@/lib/superadmin";

const USER = {
  id: "superadmin",
  email: "root@choretle.dev",
  name: "Superadmin",
  role: "superadmin" as const,
  householdId: null,
};

const SESSION: SuperadminSession = { user: USER };

function signed(): string {
  return signSuperadminSession(SESSION);
}

async function seedCrossTenantRow(requestId: string): Promise<void> {
  const db = getDb();
  await db
    .prepare(`INSERT INTO households (id, name, slug, timezone) VALUES ('hh-b', 'Household B', 'hh-b', 'UTC')`)
    .run();
  await db
    .prepare(`INSERT INTO users (id, email, name) VALUES ('u-b-parent', 'b@choretle.dev', 'Bob B')`)
    .run();
  await db
    .prepare(
      `INSERT INTO notification_events (id, household_id, type, payload, actor_user_id, request_id)
       VALUES ('nev-b', 'hh-b', 'job_auto_approved', '{}', 'u-b-parent', ?)`,
    )
    .run(requestId);
}

function jarWith(harness: TestHarness, cookie: string): void {
  harness.getCookieJar().set("superadmin-session", cookie);
}

describe("GET /api/admin/requests", () => {
  beforeEach(async () => {
    await resetDb();
    vi.stubEnv("SUPERADMIN_SECRET", "a-long-random-secret");
    vi.stubEnv("SUPERADMIN_PASSWORD", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns cross-tenant rows for a signed superadmin cookie", async () => {
    await seedCrossTenantRow("req-cross-1");
    const harness = new TestHarness();
    jarWith(harness, signed());

    const res = await harness.invokeHandler("/api/admin/requests?requestId=req-cross-1");

    expect(res.status).toBe(200);
    expect(res.body.requestId).toBe("req-cross-1");
    expect(res.body.notificationEvents).toHaveLength(1);
    expect(res.body.notificationEvents[0]).toMatchObject({
      type: "job_auto_approved",
      actor: { id: "u-b-parent", name: "Bob B" },
      household: { id: "hh-b", name: "Household B" },
    });
  });

  it("serves the member reverse lookup", async () => {
    await seedCrossTenantRow("req-cross-2");
    const harness = new TestHarness();
    jarWith(harness, signed());

    const res = await harness.invokeHandler("/api/admin/requests?userId=u-b-parent");

    expect(res.status).toBe(200);
    expect(res.body.userId).toBe("u-b-parent");
    expect(res.body.requests.map((row: { requestId: string }) => row.requestId)).toEqual([
      "req-cross-2",
    ]);
  });

  it("401s without any cookie", async () => {
    const harness = new TestHarness();
    const res = await harness.invokeHandler("/api/admin/requests?requestId=x");
    expect(res.status).toBe(401);
  });

  it("401s for a household/kid session that carries no superadmin cookie", async () => {
    const harness = new TestHarness();
    harness.getCookieJar().set("cs-kid", "some-signed-kid-session");
    const res = await harness.invokeHandler("/api/admin/requests?requestId=x");
    expect(res.status).toBe(401);
  });

  it("403s for a tampered signature", async () => {
    const value = signed();
    const last = value.slice(-1);
    const tampered = `${value.slice(0, -1)}${last === "0" ? "1" : "0"}`;
    const harness = new TestHarness();
    jarWith(harness, tampered);

    const res = await harness.invokeHandler("/api/admin/requests?requestId=x");
    expect(res.status).toBe(403);
  });

  it("403s for a validly signed cookie whose role is not superadmin", async () => {
    const payload = encodeURIComponent(
      JSON.stringify({ user: { ...USER, role: "parent" } }),
    );
    const crypto = await import("node:crypto");
    const signature = crypto
      .createHmac("sha256", "a-long-random-secret")
      .update(payload)
      .digest("hex");

    const harness = new TestHarness();
    jarWith(harness, `${payload}.${signature}`);

    const res = await harness.invokeHandler("/api/admin/requests?requestId=x");
    expect(res.status).toBe(403);
  });

  it("400s when neither query param is supplied", async () => {
    const harness = new TestHarness();
    jarWith(harness, signed());
    const res = await harness.invokeHandler("/api/admin/requests");
    expect(res.status).toBe(400);
  });

  it("400s when both query params are supplied", async () => {
    const harness = new TestHarness();
    jarWith(harness, signed());
    const res = await harness.invokeHandler("/api/admin/requests?requestId=x&userId=y");
    expect(res.status).toBe(400);
  });
});
