/**
 * Observability P2: the signed superadmin cookie (amendment A3).
 *
 * Unit: sign/verify round-trip, tampering, wrong role, fail-closed with no
 * secret. Route: POST issues a signed cookie, GET verifies it, tampering reads
 * as unauthenticated.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { resetDb } from "@/db";
import { TestHarness } from "./integration/harness";
import {
  signSuperadminSession,
  verifySuperadminSession,
} from "@/lib/superadmin";

const USER = {
  id: "superadmin",
  email: "root@choretle.dev",
  name: "Superadmin",
  role: "superadmin" as const,
  householdId: null,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("superadmin session signing", () => {
  beforeEach(() => {
    vi.stubEnv("SUPERADMIN_SECRET", "a-long-random-secret");
    vi.stubEnv("SUPERADMIN_PASSWORD", "");
  });

  it("round-trips a signed session", () => {
    const signed = signSuperadminSession({ user: USER });
    expect(verifySuperadminSession(signed)).toEqual(USER);
  });

  it("rejects a tampered signature", () => {
    const signed = signSuperadminSession({ user: USER });
    const last = signed.slice(-1);
    const tampered = `${signed.slice(0, -1)}${last === "0" ? "1" : "0"}`;
    expect(verifySuperadminSession(tampered)).toBeNull();
  });

  it("rejects a payload whose role is not superadmin", () => {
    const signed = signSuperadminSession({
      user: { ...USER, role: "superadmin" },
    });
    // Re-sign a non-superadmin user with the same secret: the signature is valid
    // but the role gate must still refuse it.
    const payload = encodeURIComponent(
      JSON.stringify({ user: { ...USER, role: "parent" } }),
    );
    const sig = crypto
      .createHmac("sha256", "a-long-random-secret")
      .update(payload)
      .digest("hex");
    expect(signed).toBeTruthy();
    expect(verifySuperadminSession(`${payload}.${sig}`)).toBeNull();
  });

  it("fails closed when no secret is configured", () => {
    vi.stubEnv("SUPERADMIN_SECRET", "");
    vi.stubEnv("SUPERADMIN_PASSWORD", "");
    expect(() => signSuperadminSession({ user: USER })).toThrow();
    // A previously-signed-but-now-secretless cookie is not trusted.
    expect(verifySuperadminSession("anything.anything")).toBeNull();
  });
});

describe("superadmin route", () => {
  beforeEach(async () => {
    await resetDb();
    vi.stubEnv("SUPERADMIN_USERNAME", "root");
    vi.stubEnv("SUPERADMIN_PASSWORD", "correct-horse-battery");
    vi.stubEnv("SUPERADMIN_SECRET", "");
  });

  function cookieValue(setCookie: string | undefined): string | null {
    if (!setCookie) return null;
    const match = setCookie.match(/superadmin-session=([^;]+)/);
    return match ? match[1] : null;
  }

  it("POST issues a signed cookie and GET verifies it", async () => {
    const harness = new TestHarness();
    const post = await harness.invokeHandler("/api/auth/superadmin", "POST", {
      username: "root",
      password: "correct-horse-battery",
    });

    expect(post.status).toBe(200);
    expect(post.body).toMatchObject({ ok: true, role: "superadmin", userId: "superadmin" });

    const value = cookieValue(post.headers["set-cookie"]);
    expect(value).toBeTruthy();
    expect(verifySuperadminSession(value)).not.toBeNull();
    expect(value).toContain(".");

    harness.getCookieJar().set("superadmin-session", value!);
    const get = await harness.invokeHandler("/api/auth/superadmin", "GET");
    expect(get.status).toBe(200);
    expect(get.body).toMatchObject({
      authenticated: true,
      user: { id: "superadmin", role: "superadmin" },
    });
  });

  it("POST signout clears the superadmin cookie", async () => {
    const harness = new TestHarness();
    const res = await harness.invokeHandler(
      "/api/auth/superadmin/signout",
      "POST",
      {},
      undefined,
      { cookie: "superadmin-session=signed-value" },
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const setCookie = res.headers["set-cookie"] ?? "";
    expect(setCookie).toContain("superadmin-session=;");
    expect(setCookie.toLowerCase()).toContain("httponly");
  });

  it("GET reports unauthenticated for a tampered cookie", async () => {
    const harness = new TestHarness();
    const post = await harness.invokeHandler("/api/auth/superadmin", "POST", {
      username: "root",
      password: "correct-horse-battery",
    });
    const value = cookieValue(post.headers["set-cookie"])!;
    const last = value.slice(-1);
    harness.getCookieJar().set(
      "superadmin-session",
      `${value.slice(0, -1)}${last === "0" ? "1" : "0"}`,
    );

    const get = await harness.invokeHandler("/api/auth/superadmin", "GET");
    expect(get.status).toBe(200);
    expect(get.body.authenticated).toBe(false);
  });
});
