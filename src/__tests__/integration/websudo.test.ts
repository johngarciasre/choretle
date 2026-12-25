/**
 * Elevation ("websudo") cookies: signed, expiring, fail-closed, and cleared on
 * signout. The Supabase client is mocked only for the password-verification
 * route; the GET verifier and cookie signing run for real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { resetDb } from "@/db";
import { TestHarness } from "./harness";
import { addHouseholdMember, signInAndGetHousehold } from "./fixtures";

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(),
}));

import { createServerClient } from "@supabase/ssr";

const SECRET = "test-websudo-secret";
const COOKIE = "webserversudo-session";

function signWebsudo(payload: Record<string, unknown>, secret = SECRET): string {
  const json = JSON.stringify(payload);
  const hash = crypto.createHmac("sha256", secret).update(json).digest("hex");
  return `${json}.${hash}`;
}

function mockSupabase(options: {
  session?: { user: { id: string; email?: string | null; user_metadata?: { name?: string } } } | null;
  signInError?: { message: string } | null;
}) {
  const signInWithPassword = vi.fn().mockResolvedValue({ error: options.signInError ?? null });
  vi.mocked(createServerClient).mockReturnValue({
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: options.session ?? null } }),
      signInWithPassword,
    },
  } as any);
  return { signInWithPassword };
}

describe("websudo routes", () => {
  beforeEach(async () => {
    await resetDb();
    vi.stubEnv("WEBSUDO_SECRET", SECRET);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
    vi.mocked(createServerClient).mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("GET reports not elevated without a cookie", async () => {
    const res = await new TestHarness().invokeHandler("/api/auth/websudo", "GET");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ elevated: false });
  });

  it("GET accepts a valid signed, unexpired cookie", async () => {
    const cookie = signWebsudo({
      userId: "parent-1",
      email: "parent@choretle.dev",
      name: "Parent",
      exp: Date.now() + 60_000,
    });

    const res = await new TestHarness().invokeHandler("/api/auth/websudo", "GET", undefined, undefined, {
      cookie: `${COOKIE}=${cookie}`,
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      elevated: true,
      user: { id: "parent-1", email: "parent@choretle.dev", name: "Parent" },
    });
  });

  it("GET rejects expired, tampered, wrong-secret and unsigned cookies", async () => {
    const base = {
      userId: "parent-1",
      email: "parent@choretle.dev",
      name: "Parent",
    };
    const valid = signWebsudo({ ...base, exp: Date.now() + 60_000 });
    const tampered = `${valid.slice(0, -1)}${valid.endsWith("0") ? "1" : "0"}`;
    const candidates = [
      signWebsudo({ ...base, exp: Date.now() - 1 }),
      tampered,
      signWebsudo({ ...base, exp: Date.now() + 60_000 }, "a-different-secret"),
      "not-a-signed-cookie",
      "{}.",
    ];

    for (const cookie of candidates) {
      const res = await new TestHarness().invokeHandler("/api/auth/websudo", "GET", undefined, undefined, {
        cookie: `${COOKIE}=${cookie}`,
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ elevated: false });
    }
  });

  it("GET fails closed when WEBSUDO_SECRET is missing", async () => {
    vi.stubEnv("WEBSUDO_SECRET", "");
    const cookie = signWebsudo({
      userId: "parent-1",
      email: "parent@choretle.dev",
      name: "Parent",
      exp: Date.now() + 60_000,
    });

    const res = await new TestHarness().invokeHandler("/api/auth/websudo", "GET", undefined, undefined, {
      cookie: `${COOKIE}=${cookie}`,
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ elevated: false });
  });

  it("POST requires a password before touching Supabase", async () => {
    const res = await new TestHarness().invokeHandler("/api/auth/websudo", "POST", {});
    expect(res.status).toBe(400);
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it("POST requires an authenticated Supabase session", async () => {
    mockSupabase({ session: null });

    const res = await new TestHarness().invokeHandler(
      "/api/auth/websudo",
      "POST",
      { password: "hunter2" },
      undefined,
      { "x-forwarded-for": "10.0.0.11" },
    );

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/No active session/);
  });

  it("POST refuses a signed-in child", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const childId = await addHouseholdMember(householdId, "child", "Kid");
    mockSupabase({
      session: { user: { id: childId, email: "kid@choretle.dev" } },
    });

    const res = await new TestHarness().invokeHandler(
      "/api/auth/websudo",
      "POST",
      { password: "hunter2" },
      undefined,
      { "x-forwarded-for": "10.0.0.12" },
    );

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Parent access required");
  });

  it("POST rejects a wrong password and issues a signed cookie on success", async () => {
    const parent = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(parent);

    mockSupabase({
      session: { user: { id: userId, email: "admin@choretle.dev", user_metadata: { name: "Admin" } } },
      signInError: { message: "Invalid login credentials" },
    });
    const wrong = await new TestHarness().invokeHandler(
      "/api/auth/websudo",
      "POST",
      { password: "wrong" },
      undefined,
      { "x-forwarded-for": "10.0.0.13" },
    );
    expect(wrong.status).toBe(401);
    expect(wrong.headers["set-cookie"]).toBeUndefined();

    const { signInWithPassword } = mockSupabase({
      session: { user: { id: userId, email: "admin@choretle.dev", user_metadata: { name: "Admin" } } },
    });
    const success = await new TestHarness().invokeHandler(
      "/api/auth/websudo",
      "POST",
      { password: "correct" },
      undefined,
      { "x-forwarded-for": "10.0.0.14" },
    );

    expect(success.status).toBe(200);
    expect(success.body).toMatchObject({ ok: true });
    expect(signInWithPassword).toHaveBeenCalledWith({
      email: "admin@choretle.dev",
      password: "correct",
    });

    const setCookie = success.headers["set-cookie"] ?? "";
    expect(setCookie).toContain(`${COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie.toLowerCase()).not.toContain("httponly=true");
    expect(setCookie.toLowerCase()).not.toContain("secure=true");
    const value = setCookie.match(new RegExp(`${COOKIE}=([^;]+)`))?.[1];
    expect(value).toBeTruthy();
    expect(value).toContain(".");

    const verify = await new TestHarness().invokeHandler("/api/auth/websudo", "GET", undefined, undefined, {
      cookie: `${COOKIE}=${value}`,
    });
    expect(verify.status).toBe(200);
    expect(verify.body).toMatchObject({
      elevated: true,
      user: { id: userId, email: "admin@choretle.dev", name: "Admin" },
    });

    // The household exists only so the role lookup is against a real membership.
    expect(householdId).toBeTruthy();
  });

  it("POST rate-limits repeated failed elevation attempts", async () => {
    const parent = new TestHarness();
    const { userId } = await signInAndGetHousehold(parent);
    mockSupabase({
      session: { user: { id: userId, email: "admin@choretle.dev" } },
      signInError: { message: "Invalid login credentials" },
    });

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const res = await new TestHarness().invokeHandler(
        "/api/auth/websudo",
        "POST",
        { password: "wrong" },
        undefined,
        { "x-forwarded-for": "10.0.0.15" },
      );
      expect(res.status).toBe(401);
    }

    const blocked = await new TestHarness().invokeHandler(
      "/api/auth/websudo",
      "POST",
      { password: "wrong" },
      undefined,
      { "x-forwarded-for": "10.0.0.15" },
    );
    expect(blocked.status).toBe(429);
  });

  it("POST resolves a Supabase provider_uid through auth_identities to the local parent membership", async () => {
    const parent = new TestHarness();
    const { userId } = await signInAndGetHousehold(parent);
    const supabaseUid = "supa-uuid-linked-parent";
    const { getDb } = await import("@/db");
    await getDb()
      .prepare(`insert into auth_identities (id, user_id, provider, provider_uid, email) values (?, ?, 'supabase', ?, ?)`)
      .run("ident-linked-parent", userId, supabaseUid, "admin@choretle.dev");

    mockSupabase({
      session: { user: { id: supabaseUid, email: "admin@choretle.dev", user_metadata: { name: "Admin" } } },
    });

    const res = await new TestHarness().invokeHandler(
      "/api/auth/websudo",
      "POST",
      { password: "correct" },
      undefined,
      { "x-forwarded-for": "10.0.0.16" },
    );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(res.headers["set-cookie"]).toContain(`${COOKIE}=`);
  });

  it("POST signout clears the websudo cookie", async () => {
    const res = await new TestHarness().invokeHandler(
      "/api/auth/websudo/signout",
      "POST",
      {},
      undefined,
      { cookie: `${COOKIE}=whatever` },
    );

    expect(res.status).toBe(200);
    const setCookie = res.headers["set-cookie"] ?? "";
    expect(setCookie).toMatch(new RegExp(`${COOKIE}=;`));
    expect(setCookie.toLowerCase()).toContain("httponly");
    expect(setCookie.toLowerCase()).toContain("max-age=0");
  });
});
