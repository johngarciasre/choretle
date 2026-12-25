import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./harness";
import { resetDb } from "@/db";

describe("Auth Flow Integration", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("POST /api/auth/signin creates dev session cookie", async () => {
    const harness = new TestHarness();
    const res = await harness.signIn("admin@choretle.dev");

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.userId).toMatch(/^dev-user-/);
    expect(res.headers["set-cookie"]).toContain("dev-session=");
  });

  it("first user to sign up gets parent role", async () => {
    const harness = new TestHarness();
    const res = await harness.signIn("admin@choretle.dev");

    expect(res.status).toBe(200);
    expect(res.body.role).toBe("parent");
  });

  it("signing up without an invite makes you a parent of a new household", async () => {
    const harness = new TestHarness();
    // Reset DB for clean state
    await resetDb();

    const res = await harness.invokeHandler("/api/auth/signup", "POST", {
      email: "first@choretle.dev",
      password: "password123",
      name: "First User",
    });

    expect(res.status).toBe(200);
    expect(res.body.role).toBe("parent");
    expect(res.body.householdId).toBeTruthy();

    const me = await harness.invokeHandler("/api/auth/me", "GET");
    expect(me.body.user.role).toBe("parent");
    expect(me.body.householdId).toBe(res.body.householdId);
  });

  it("GET /api/auth/me without a cookie reports unauthenticated", async () => {
    const harness = new TestHarness();
    const res = await harness.invokeHandler("/api/auth/me", "GET");

    expect(res.status).toBe(200);
    expect(res.body.authenticated).toBe(false);
  });

  it("GET /api/auth/me with valid cookie returns user info", async () => {
    const harness = new TestHarness();
    // Reset DB for clean state to ensure first user is parent
    await resetDb();
    
    await harness.signIn("admin@choretle.dev");

    const res = await harness.invokeHandler("/api/auth/me", "GET");
    expect(res.status).toBe(200);
    expect(res.body.authenticated).toBe(true);
    expect(res.body.user.id).toMatch(/^dev-user-/);
  });

  it("POST /api/auth/signout clears session cookie", async () => {
    const harness = new TestHarness();

    // Sign in first
    await resetDb();
    await harness.signIn("admin@choretle.dev");
    expect(harness.getCookieJar().get("dev-session")).toBeTruthy();

    // Sign out
    const res = await harness.signOut();
    expect(res.status).toBe(200);
    expect(harness.getCookieJar().get("dev-session")).toBeNull();

    // Try to access protected route — should return authenticated: false (not 401, as /me is a public status check)
    const protectedRes = await harness.invokeHandler("/api/auth/me", "GET");
    expect(protectedRes.status).toBe(200);
    expect(protectedRes.body.authenticated).toBe(false);
  });

  it("POST /api/auth/signout actually tells the browser to drop dev-session", async () => {
    // Regression: the route appended the clear with `headers.append` while the
    // PIN cookies were cleared through `response.cookies.set`; the two paths
    // collided and the `dev-session` clear was dropped, so a dev session could
    // never end. `signOut()` clears the jar itself, which hid this — so assert
    // the response header the browser actually acts on.
    const harness = new TestHarness();
    await resetDb();
    await harness.signIn("admin@choretle.dev");

    const res = await harness.invokeHandler("/api/auth/signout", "POST");

    expect(res.status).toBe(200);
    const setCookie = res.headers["set-cookie"] ?? "";
    expect(setCookie).toMatch(/dev-session=;/);
    // A clearing cookie, not a re-issue: no signature survives.
    expect(setCookie).toMatch(/dev-session=;[^,]{0,60}Max-Age=0/i);
  });

  it("each new account gets its own household instead of joining the first one", async () => {
    const harness = new TestHarness();

    await resetDb();
    const first = await harness.signIn("first@choretle.dev");
    expect(first.body.role).toBe("parent");
    expect(harness.getCookieJar().get("dev-session")).toBeTruthy();

    const second = await harness.signIn("second@choretle.dev");
    expect(second.status).toBe(200);
    expect(second.body.role).toBe("parent");
    expect(second.body.householdId).toBeTruthy();
    expect(second.body.householdId).not.toBe(first.body.householdId);
  });

  it("GET /api/auth/signup returns session info when logged in", async () => {
    const harness = new TestHarness();
    await resetDb();
    await harness.signIn("admin@choretle.dev");

    const res = await harness.invokeHandler("/api/auth/signup", "GET");
    expect(res.status).toBe(200);
    expect(res.body.authenticated).toBe(true);
  });

  it("POST /api/auth/signout preserves cs-device unless clearDevice is true and clears websudo and ch-household", async () => {
    const harness = new TestHarness();
    await resetDb();
    await harness.signIn("admin@choretle.dev");

    const normal = await harness.invokeHandler("/api/auth/signout", "POST", {});
    expect(normal.status).toBe(200);
    const normalCookies = normal.headers["set-cookie"] ?? "";
    expect(normalCookies).toMatch(/cs-kid=;[^,]{0,80}Max-Age=0/i);
    expect(normalCookies).toMatch(/cs-tablet=;[^,]{0,80}Max-Age=0/i);
    expect(normalCookies).toMatch(/webserversudo-session=;[^,]{0,80}Max-Age=0/i);
    expect(normalCookies).toMatch(/ch-household=;[^,]{0,80}Max-Age=0/i);
    expect(normalCookies).not.toMatch(/cs-device=/);

    const forgetDevice = await harness.invokeHandler("/api/auth/signout", "POST", { clearDevice: true });
    expect(forgetDevice.status).toBe(200);
    expect(forgetDevice.headers["set-cookie"] ?? "").toMatch(/cs-device=;[^,]{0,80}Max-Age=0/i);
  });
});
