/**
 * Signed superadmin session (observability P2, amendment A3).
 *
 * The original cookie was `encodeURIComponent(JSON.stringify(session))` with no
 * signature: anyone could forge "superadmin" and reach the admin surface. The
 * value is now an HMAC-SHA256 over the encoded payload, keyed by
 * `SUPERADMIN_SECRET` (falling back to `SUPERADMIN_PASSWORD`). If neither is set
 * the helper fails closed — signing throws and verification returns null.
 *
 * Server-only: `node:crypto` is not available in the edge runtime, so this must
 * never be imported by middleware or a client component.
 */
import crypto from "node:crypto";

export const SUPERADMIN_COOKIE = "superadmin-session";

export interface SuperadminUser {
  id: string;
  email: string;
  name: string;
  role: "superadmin";
  householdId: null;
}

export interface SuperadminSession {
  user: SuperadminUser;
}

/** `SUPERADMIN_SECRET`, falling back to `SUPERADMIN_PASSWORD`; null when unset. */
function sessionSecret(): string | null {
  return process.env.SUPERADMIN_SECRET || process.env.SUPERADMIN_PASSWORD || null;
}

function hmacHex(payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

/** Constant-time string equality; false unless the lengths line up. */
function signaturesMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/**
 * Sign a session into the cookie value. Throws when no secret is configured:
 * an unsigned superadmin cookie is unforgeable-by-accident only, not by design.
 */
export function signSuperadminSession(session: SuperadminSession): string {
  const secret = sessionSecret();
  if (!secret) {
    throw new Error("superadmin session secret is not configured");
  }
  const payload = encodeURIComponent(JSON.stringify(session));
  return `${payload}.${hmacHex(payload, secret)}`;
}

/**
 * Verify a raw cookie value and return its superadmin user, or null when the
 * signature is missing/tampered, no secret is set, the role is not superadmin,
 * or the id is empty.
 */
export function verifySuperadminSession(raw?: string | null): SuperadminUser | null {
  if (!raw) return null;
  const secret = sessionSecret();
  if (!secret) return null;

  // Split on the last dot: the encoded JSON can contain dots, the hex signature
  // cannot.
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;

  const payload = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  if (!signaturesMatch(signature, hmacHex(payload, secret))) return null;

  try {
    const decoded = JSON.parse(decodeURIComponent(payload));
    const user = decoded?.user ?? decoded;
    if (user?.role !== "superadmin") return null;
    const id = user?.sub ?? user?.id;
    if (typeof id !== "string" || id.length === 0) return null;
    return {
      id,
      email: typeof user.email === "string" ? user.email : "",
      name: typeof user.name === "string" ? user.name : "",
      role: "superadmin",
      householdId: null,
    };
  } catch {
    return null;
  }
}
