/**
 * P0 O3 audit: route-level catch sites must log the safe shape
 * `{ err: String(err), stack }`, never a raw error object (pg errors carry
 * `detail`/`hint`/`where`, and a unique violation's detail contains an id).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb } from "@/db";
import { signInAndGetHousehold } from "./integration/fixtures";
import { poisonedPgError, poisonQuery, expectNoIds } from "./helpers/o3Logs";

const supa = vi.hoisted(() => ({
  signInWithPassword: null as any,
  signUp: null as any,
  signOut: null as any,
  getSession: null as any,
}));

vi.mock("@/lib/logger.server", () => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/supabase", () => {
  const client = () => ({
    auth: {
      signInWithPassword: (...args: any[]) => supa.signInWithPassword(...args),
      signUp: (...args: any[]) => supa.signUp(...args),
      signOut: (...args: any[]) => supa.signOut(...args),
      getSession: () => supa.getSession(),
    },
  });
  return {
    getSupabaseMiddlewareClient: async () => client(),
    getSupabaseClient: () => client(),
    getSession: async () => supa.getSession(),
  };
});

import { error as logError } from "@/lib/logger.server";

function callWithMessage(message: string): unknown[] {
  const call = (logError as any).mock.calls.find(
    (c: unknown[]) => c[0] === message || c[1] === message,
  );
  expect(call, `expected a log call for ${message}`).toBeTruthy();
  return call as unknown[];
}

function payloadOf(call: unknown[]): Record<string, unknown> {
  const payload = call.find((arg) => arg && typeof arg === "object" && !(arg instanceof Error));
  expect(payload).toBeTypeOf("object");
  return payload as Record<string, unknown>;
}

function expectSafeShape(call: unknown[]) {
  const payload = payloadOf(call);
  expectNoIds(call);
  expect(typeof payload.err).toBe("string");
  expect(JSON.stringify(payload)).not.toContain("Key (id)=");
  expect(JSON.stringify(payload)).not.toContain("poison-hint");
}

function productionSupabase() {
  vi.stubEnv("AUTH_MODE", "production");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
}

describe("O3 route log payloads", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    vi.stubEnv("AUTH_MODE", "dev");
    supa.signInWithPassword = async () => ({
      data: { user: { id: "supabase-uid", email: "person@example.com" } },
      error: null,
    });
    supa.signUp = async () => ({
      data: { user: { id: "supabase-uid", email: "person@example.com" } },
      error: null,
    });
    supa.signOut = async () => ({ error: null });
    supa.getSession = async () => ({ data: { session: null } });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("signin logs a database sync failure in the safe shape", async () => {
    productionSupabase();
    const harness = new TestHarness();
    const restore = poisonQuery(/select user_id from auth_identities/, poisonedPgError());
    try {
      const res = await harness.invokeHandler("/api/auth/signin", "POST", {
        email: "person@example.com",
        password: "secret",
      });
      expect(res.status).toBe(200);
    } finally {
      restore();
    }
    expectSafeShape(callWithMessage("[SIGNIN] Database sync failed"));
  });

  it("signup (production) logs a database sync failure in the safe shape", async () => {
    productionSupabase();
    const harness = new TestHarness();
    const restore = poisonQuery(/select user_id from auth_identities/, poisonedPgError());
    try {
      const res = await harness.invokeHandler("/api/auth/signup", "POST", {
        email: "person@example.com",
        password: "secret",
        name: "Person",
      });
      expect(res.status).toBe(200);
    } finally {
      restore();
    }
    expectSafeShape(callWithMessage("[SIGNUP] Database sync failed"));
  });

  it("signup (dev) logs a database operation failure in the safe shape", async () => {
    const harness = new TestHarness();
    const restore = poisonQuery(/select id, email, name from users/, poisonedPgError());
    try {
      const res = await harness.invokeHandler("/api/auth/signup", "POST", {
        email: "person@example.com",
        password: "secret",
        name: "Person",
      });
      expect(res.status).toBe(500);
    } finally {
      restore();
    }
    expectSafeShape(callWithMessage("[SIGNUP] Database operations failed"));
  });

  it("slates POST logs a database failure in the safe shape", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const restore = poisonQuery(/SELECT \* FROM slates WHERE id =/, poisonedPgError());
    try {
      const res = await harness.invokeHandler("/api/slates", "POST", { name: "Kitchen" });
      expect(res.status).toBe(500);
    } finally {
      restore();
    }
    expectSafeShape(callWithMessage("Slates POST failed"));
  });

  it("slate tasks GET logs a database failure in the safe shape", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const slate = await harness.invokeHandler("/api/slates", "POST", { name: "Kitchen" });
    expect(slate.status).toBe(201);
    void householdId;

    const restore = poisonQuery(/SELECT id FROM slates WHERE id =/, poisonedPgError());
    try {
      const res = await harness.invokeHandler(
        "/api/slates/[slateId]/tasks",
        "GET",
        undefined,
        { slateId: slate.body.id },
      );
      expect(res.status).toBe(500);
    } finally {
      restore();
    }
    expectSafeShape(callWithMessage("Slate tasks GET failed"));
  });

  it("signout POST logs a failure in the safe shape", async () => {
    productionSupabase();
    supa.signOut = async () => {
      throw poisonedPgError();
    };
    const harness = new TestHarness();
    const res = await harness.invokeHandler("/api/auth/signout", "POST", {});
    expect(res.status).toBe(200);
    expectSafeShape(callWithMessage("Sign out failed"));
  });

  it("signout GET logs a failure in the safe shape", async () => {
    productionSupabase();
    supa.getSession = async () => {
      throw poisonedPgError();
    };
    const harness = new TestHarness();
    const res = await harness.invokeHandler("/api/auth/signout", "GET");
    expect(res.status).toBe(500);
    expectSafeShape(callWithMessage("Sign out GET failed"));
  });
});
