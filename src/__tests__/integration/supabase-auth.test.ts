/**
 * Production-mode (Supabase) auth pipeline regression tests:
 *  - proxy allows `/auth/signin` without redirecting to itself
 *  - proxy resolves optional-auth routes (`/api/auth/me`, `/api/kiosk/*`)
 *    when a Supabase session exists without redirecting unauthenticated callers
 *  - Supabase `setAll` cookies propagate onto HTTP responses in signin, signup,
 *    signout and proxy session refreshes
 *  - signup reports `requiresEmailConfirmation: true` when Supabase withholds a session
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { resetDb } from "@/db";
import { TestHarness } from "./harness";

type CookieToSet = { name: string; value: string; options?: Record<string, unknown> };

const mockState = vi.hoisted(() => ({
  getSession: vi.fn(),
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  signOut: vi.fn(),
  cookiesToSet: [] as CookieToSet[],
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn((_url: string, _key: string, opts: any) => {
    const emitCookies = () => {
      if (mockState.cookiesToSet.length > 0 && opts?.cookies?.setAll) {
        opts.cookies.setAll(mockState.cookiesToSet);
      }
    };
    return {
      auth: {
        getSession: async () => {
          emitCookies();
          return mockState.getSession();
        },
        signInWithPassword: async (creds: unknown) => {
          emitCookies();
          return mockState.signInWithPassword(creds);
        },
        signUp: async (creds: unknown) => {
          emitCookies();
          return mockState.signUp(creds);
        },
        signOut: async (...args: unknown[]) => {
          emitCookies();
          return mockState.signOut(...args);
        },
      },
    };
  }),
  createBrowserClient: vi.fn(),
}));

import { proxy } from "@/proxy";

function prodMode() {
  vi.stubEnv("AUTH_MODE", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("WEBSUDO_SECRET", "test-secret");
}

describe("Production-mode Supabase auth pipeline", () => {
  beforeEach(async () => {
    await resetDb();
    prodMode();
    mockState.getSession.mockReset().mockResolvedValue({ data: { session: null } });
    mockState.signInWithPassword.mockReset();
    mockState.signUp.mockReset();
    mockState.signOut.mockReset().mockResolvedValue({ error: null });
    mockState.cookiesToSet = [];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("places proxy.ts inside src/ alongside src/app so Next.js discovers it", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    expect(fs.existsSync(path.join(process.cwd(), "src", "proxy.ts"))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), "proxy.ts"))).toBe(false);
  });

  it("lets /auth/signin through in production mode without a redirect loop", async () => {
    const request = new NextRequest("http://localhost/auth/signin", {
      headers: { "x-user-id": "forged" },
    });
    const response = await proxy(request);
    expect(response.status).not.toBe(307);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-request-x-user-id")).not.toBe("forged");
  });

  it("lets anonymous / through in production mode while redirecting /dashboard and signed-in /", async () => {
    const anonRoot = await proxy(
      new NextRequest("http://localhost/", { headers: { "x-user-id": "forged" } }),
    );
    expect(anonRoot.status).not.toBe(307);
    expect(anonRoot.headers.get("location")).toBeNull();
    expect(anonRoot.headers.get("x-middleware-request-x-user-id")).not.toBe("forged");

    const anonDash = await proxy(new NextRequest("http://localhost/dashboard"));
    expect(anonDash.status).toBe(307);
    expect(anonDash.headers.get("location")).toContain("/auth/signin");

    mockState.getSession.mockResolvedValue({
      data: {
        session: {
          user: { id: "supa-root-1", email: "parent@example.com", user_metadata: { role: "parent" } },
        },
      },
    });
    const authedRoot = await proxy(new NextRequest("http://localhost/"));
    expect(authedRoot.status).toBe(307);
    expect(authedRoot.headers.get("location")).toBeTruthy();
  });

  it("lets anonymous / through in dev mode without minting a random dev-session cookie", async () => {
    vi.stubEnv("AUTH_MODE", "dev");
    const anonRoot = await proxy(
      new NextRequest("http://localhost/", { headers: { "x-user-id": "forged" } }),
    );
    expect(anonRoot.status).not.toBe(307);
    expect(anonRoot.headers.get("location")).toBeNull();
    expect(anonRoot.headers.get("set-cookie") ?? "").not.toContain("dev-session=");
    expect(anonRoot.headers.get("x-middleware-request-x-user-id")).not.toBe("forged");
  });

  it("forwards Supabase identity on /api/auth/me and /api/kiosk/wallboard when signed in, and passes through when anonymous", async () => {
    // Anonymous caller: no 307 redirect, forged identity stripped.
    for (const path of ["/api/auth/me", "/api/kiosk/wallboard"]) {
      const anon = await proxy(
        new NextRequest(`http://localhost${path}`, { headers: { "x-user-id": "forged" } }),
      );
      expect(anon.status, path).not.toBe(307);
      expect(anon.headers.get("x-middleware-request-x-user-id"), path).not.toBe("forged");
    }

    // Authenticated Supabase adult: x-user-id forwarded and refreshed cookies applied.
    mockState.cookiesToSet = [{ name: "sb-proj-auth-token", value: "refreshed-jwt", options: { path: "/" } }];
    mockState.getSession.mockResolvedValue({
      data: {
        session: {
          user: { id: "supa-uid-1", email: "parent@example.com", user_metadata: { role: "parent" } },
        },
      },
    });

    for (const path of ["/api/auth/me", "/api/kiosk/wallboard"]) {
      const authed = await proxy(new NextRequest(`http://localhost${path}`));
      expect(authed.status, path).not.toBe(307);
      expect(authed.headers.get("x-middleware-request-x-user-id"), path).toBe("supa-uid-1");
      expect(authed.headers.get("set-cookie"), path).toContain("sb-proj-auth-token=refreshed-jwt");
    }
  });

  it("propagates Supabase session cookies on POST /api/auth/signin", async () => {
    mockState.cookiesToSet = [
      { name: "sb-proj-auth-token", value: "jwt-token-123", options: { path: "/", httpOnly: true } },
    ];
    mockState.signInWithPassword.mockResolvedValue({
      data: {
        user: { id: "supa-uid-2", email: "alice@example.com", user_metadata: { name: "Alice" } },
        session: { access_token: "jwt-token-123" },
      },
      error: null,
    });

    const res = await new TestHarness().invokeHandler(
      "/api/auth/signin",
      "POST",
      { email: "alice@example.com", password: "secret" },
      undefined,
      { "x-forwarded-for": "10.0.1.1" },
    );

    expect(res.status).toBe(200);
    expect(res.headers["set-cookie"]).toContain("sb-proj-auth-token=jwt-token-123");
  });

  it("propagates Supabase cookies on POST /api/auth/signup and flags missing session as email confirmation", async () => {
    mockState.cookiesToSet = [
      { name: "sb-proj-auth-token", value: "signup-jwt", options: { path: "/" } },
    ];
    mockState.signUp.mockResolvedValue({
      data: {
        user: { id: "supa-uid-3", email: "new@example.com", user_metadata: { name: "New Parent" } },
        session: { access_token: "signup-jwt" },
      },
      error: null,
    });

    const immediate = await new TestHarness().invokeHandler("/api/auth/signup", "POST", {
      email: "new@example.com",
      password: "Password123!",
      name: "New Parent",
    });
    expect(immediate.status).toBe(200);
    expect(immediate.body.requiresEmailConfirmation).toBe(false);
    expect(immediate.headers["set-cookie"]).toContain("sb-proj-auth-token=signup-jwt");

    mockState.cookiesToSet = [];
    mockState.signUp.mockResolvedValue({
      data: {
        user: { id: "supa-uid-4", email: "confirm@example.com", user_metadata: { name: "Confirm Parent" } },
        session: null,
      },
      error: null,
    });

    const confirm = await new TestHarness().invokeHandler("/api/auth/signup", "POST", {
      email: "confirm@example.com",
      password: "Password123!",
      name: "Confirm Parent",
    });
    expect(confirm.status).toBe(200);
    expect(confirm.body.requiresEmailConfirmation).toBe(true);
  });

  it("matches exact public API routes without pre-authorizing sibling prefixes", async () => {
    for (const path of ["/api/metrics", "/api/internal/tick", "/api/admin/requests"]) {
      const exact = await proxy(new NextRequest(`http://localhost${path}`));
      expect(exact.status, path).not.toBe(307);

      const probe = await proxy(new NextRequest(`http://localhost${path}-probe`));
      expect(probe.status, `${path}-probe`).toBe(307);
      expect(probe.headers.get("location"), `${path}-probe`).toContain("/auth/signin");
    }
  });

  it("clears webserversudo-session and ch-household on production signout while preserving cs-device by default", async () => {
    const res = await new TestHarness().invokeHandler(
      "/api/auth/signout",
      "POST",
      {},
      undefined,
      { cookie: "webserversudo-session=abc; ch-household=hh-1; cs-device=dev-tok" },
    );
    expect(res.status).toBe(200);
    const setCookie = res.headers["set-cookie"] ?? "";
    expect(setCookie).toMatch(/webserversudo-session=;[^,]{0,80}Max-Age=0/i);
    expect(setCookie).toMatch(/ch-household=;[^,]{0,80}Max-Age=0/i);
    expect(setCookie).toMatch(/cs-kid=;[^,]{0,80}Max-Age=0/i);
    expect(setCookie).toMatch(/cs-tablet=;[^,]{0,80}Max-Age=0/i);
    expect(setCookie).not.toMatch(/cs-device=/);

    const withClear = await new TestHarness().invokeHandler(
      "/api/auth/signout",
      "POST",
      { clearDevice: true },
    );
    expect(withClear.status).toBe(200);
    expect(withClear.headers["set-cookie"] ?? "").toMatch(/cs-device=;[^,]{0,80}Max-Age=0/i);
  });

  it("resets the signin rate-limit counter after a successful Supabase sign-in", async () => {
    const headers = { "x-forwarded-for": "10.0.9.9" };
    mockState.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Invalid login credentials" },
    });

    for (let i = 0; i < 8; i++) {
      const fail = await new TestHarness().invokeHandler(
        "/api/auth/signin",
        "POST",
        { email: "rl@example.com", password: "wrong" },
        undefined,
        headers,
      );
      expect(fail.status).toBe(401);
    }

    mockState.signInWithPassword.mockResolvedValue({
      data: {
        user: { id: "supa-rl-1", email: "rl@example.com", user_metadata: { name: "RL" } },
        session: { access_token: "ok-jwt" },
      },
      error: null,
    });
    const ok = await new TestHarness().invokeHandler(
      "/api/auth/signin",
      "POST",
      { email: "rl@example.com", password: "right" },
      undefined,
      headers,
    );
    expect(ok.status).toBe(200);

    // If attempts were cleared, another 8 wrong attempts stay 401 instead of tripping 429 on attempt 3.
    mockState.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Invalid login credentials" },
    });
    for (let i = 0; i < 4; i++) {
      const failAgain = await new TestHarness().invokeHandler(
        "/api/auth/signin",
        "POST",
        { email: "rl@example.com", password: "wrong" },
        undefined,
        headers,
      );
      expect(failAgain.status).toBe(401);
    }
  });
});
