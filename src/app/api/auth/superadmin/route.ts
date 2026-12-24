import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { clientKey, clearAttempts, tooManyAttempts } from "@/lib/rate-limit";
import {
  SUPERADMIN_COOKIE,
  signSuperadminSession,
  verifySuperadminSession,
  type SuperadminSession,
  type SuperadminUser,
} from "@/lib/superadmin";

/** Fixed-length comparison: timingSafeEqual throws when input lengths differ. */
function safeEqual(a: string, b: string): boolean {
  const digest = (value: string) => crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

/**
 * Set a signed superadmin session cookie on response headers.
 */
function setSuperadminSessionCookie(
  responseHeaders: Headers,
  session: SuperadminSession,
): void {
  const signed = signSuperadminSession(session);
  responseHeaders.set(
    "set-cookie",
    `${SUPERADMIN_COOKIE}=${signed}; path=/; secure=true; httpOnly=true; sameSite=lax`,
  );
}

async function POST(request: NextRequest) {
  const body = await request.json();
  const username = (body?.username ?? "").toString().trim();
  const password = (body?.password ?? "").toString();

  if (tooManyAttempts(clientKey(request, "superadmin"))) {
    return NextResponse.json({ error: "Too many attempts. Try again later." }, { status: 429 });
  }

  const expectedUsername = process.env.SUPERADMIN_USERNAME ?? "";
  const expectedPassword = process.env.SUPERADMIN_PASSWORD ?? "";

  if (!expectedUsername || !expectedPassword) {
    return NextResponse.json(
      { error: "Superadmin is not configured. Set SUPERADMIN_USERNAME and SUPERADMIN_PASSWORD env vars." },
      { status: 501 },
    );
  }

  // Hash both sides so the comparison has a fixed length — timingSafeEqual
  // throws on differing lengths, which previously surfaced as a 500.
  if (username !== expectedUsername || !safeEqual(password, expectedPassword)) {
    return NextResponse.json({ error: "Invalid superadmin credentials" }, { status: 401 });
  }
  clearAttempts(clientKey(request, "superadmin"));

  const user: SuperadminUser = {
    id: "superadmin",
    email: expectedUsername,
    name: "Superadmin",
    role: "superadmin",
    householdId: null,
  };

  const session: SuperadminSession = { user };

  const response = NextResponse.json({
    ok: true,
    userId: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  });

  setSuperadminSessionCookie(response.headers, session);
  return response;
}

async function GET(request: NextRequest) {
  const cookieHeader = request.headers.get("cookie") || "";
  const setCookie = cookieHeader.split(";").find((c) => c.includes(SUPERADMIN_COOKIE));

  if (!setCookie) {
    return NextResponse.json({ authenticated: false });
  }

  const value = setCookie.replace(`${SUPERADMIN_COOKIE}=`, "").trim();
  const user = verifySuperadminSession(value);

  if (!user) {
    return NextResponse.json({ authenticated: false });
  }

  return NextResponse.json({
    authenticated: true,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
  });
}

const GET_impl = withRoute("GET /api/auth/superadmin", withTenant(GET));
export { GET_impl as GET };
const POST_impl = withRoute("POST /api/auth/superadmin", withTenant(POST));
export { POST_impl as POST };
