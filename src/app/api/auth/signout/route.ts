import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseMiddlewareClient } from "@/lib/supabase";
import { verifyDevSession, DEV_COOKIE_NAME } from "@/lib/dev-auth";
import { error } from "@/lib/logger.server";
import { verifyAuth } from "@/lib/auth";
import { cookieOptions, revokeSession, sessionCookieNames } from "@/lib/session";

/** Clear session cookies on sign-out, preserving the shared tablet picker cookie unless requested. */
function clearSessionCookies(response: NextResponse, clearDevice = false): NextResponse {
  const names = sessionCookieNames();
  const toClear = clearDevice ? [names.kid, names.tablet, names.device] : [names.kid, names.tablet];
  for (const name of toClear) {
    response.cookies.set(name, "", cookieOptions(0));
  }
  const shared = {
    path: "/",
    maxAge: 0,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
  };
  response.cookies.set("webserversudo-session", "", shared);
  response.cookies.set("ch-household", "", shared);
  return response;
}

/**
 * Check if Supabase credentials are properly configured.
 */
function hasSupabaseConfig(): boolean {
  return !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

/**
 * Sign out user and clear session cookies.
 * In dev mode (AUTH_MODE=dev), clears the dev session cookie.
 * Supports global signout via body { type: 'global' } to terminate all sessions.
 */
async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const isGlobal = body.type === "global";

    // A PIN session is revoked server-side; clearing the cookie alone would
    // leave a live row behind on a tablet that was walked away from.
    const sessionAuth = await verifyAuth(request);
    if (sessionAuth?.sessionId) await revokeSession(sessionAuth.sessionId);

    // ─── Dev Mode: clear the dev session cookie ───────────────────────────────
    // The old `dev-signout=true` flag is deliberately gone, not lost in the
    // rewrite: nothing ever read it. NavBar sets its own same-named cookie on
    // the signin page purely to drop its cached user.
    if (process.env.AUTH_MODE === "dev") {
      const response = NextResponse.json(
        {
          ok: true,
          message: "Successfully logged out (dev mode)"
        },
        { status: 200 }
      );

      // Clear the dev session through `response.cookies`, the same path the
      // signin route and the PIN cookies use. Mixing `headers.append` with
      // `response.cookies.set` used to drop this header, so the browser kept
      // `dev-session` and the app never logged the user out.
      response.cookies.set(DEV_COOKIE_NAME, "", { ...cookieOptions(0), httpOnly: true });
      response.cookies.set("choretle_mode", "", { ...cookieOptions(0), httpOnly: true });
      return clearSessionCookies(response, Boolean(body.clearDevice));
    }

    // ─── Production Mode: Use Supabase Auth ────────────────
    
    if (!hasSupabaseConfig()) {
      return NextResponse.json(
        { 
          ok: true, 
          message: "No active session to log out" 
        },
        { status: 200 }
      );
    }

    const pendingCookies: Array<{ name: string; value: string; options?: Parameters<NextResponse["cookies"]["set"]>[2] }> = [];
    const supabase = await getSupabaseMiddlewareClient(request, pendingCookies);

    if (isGlobal) {
      await supabase.auth.signOut({ scope: "global" });
    } else {
      await supabase.auth.signOut();
    }

    // Also clear any Supabase-related cookies that might persist after signOut()
    const response = NextResponse.json(
      { 
        ok: true, 
        message: isGlobal ? "Successfully logged out from all sessions" : "Successfully logged out" 
      },
      { status: 200 }
    );

    for (const cookie of pendingCookies) {
      response.cookies.set(cookie.name, cookie.value, cookie.options);
    }

    // Clear all sb-* cookies (standard Supabase + custom ones set by signin)
    for (const cookie of request.cookies.getAll()) {
      if (cookie.name.startsWith("sb-")) {
        response.cookies.delete(cookie.name);
      }
    }

    return clearSessionCookies(response, Boolean(body.clearDevice));
  } catch (e) {
    error("Sign out failed", { err: String(e), stack: (e as Error).stack });
    
    return NextResponse.json(
      { 
        ok: true, 
        message: "Logged out (with potential errors)" 
      },
      { status: 200 }
    );
  }
}

/**
 * GET endpoint for signout page (returns the current session if logged in).
 * In dev mode, checks for dev session cookie.
 */
async function GET(request: NextRequest) {
  try {
    // ─── Dev Mode: Check dev session cookie ────────────────
    if (process.env.AUTH_MODE === "dev") {
      const cookieHeader = request.headers.get("cookie") || "";
      const setCookie = cookieHeader.split(";").find((c) => c.includes(DEV_COOKIE_NAME));

      if (!setCookie) {
        return NextResponse.json({ authenticated: false });
      }

      const value = setCookie.replace(`${DEV_COOKIE_NAME}=`, "").trim();
      const user = await verifyDevSession(value);

      if (user) {
        return NextResponse.json({
          authenticated: true,
          user: {
            id: user.id,
            email: user.email,
            role: user.role || "child",
          },
        });
      }

      return NextResponse.json({ authenticated: false });
    }

    // ─── Production Mode: Use Supabase Auth ────────────────
    
    const supabase = await getSupabaseMiddlewareClient(request);
    
    // Get the current session
    const { data: { session } } = await supabase.auth.getSession();

    if (session) {
      return NextResponse.json({
        authenticated: true,
        user: {
          id: session.user.id,
          email: session.user.email,
          role: session.user.user_metadata?.role || "child",
        },
      });
    }

    return NextResponse.json({ authenticated: false });
  } catch (e) {
    error("Sign out GET failed", { err: String(e), stack: (e as Error).stack });
    return NextResponse.json({ authenticated: false, error: "Failed to check session" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/auth/signout", withTenant(GET));
export { GET_impl as GET };
const POST_impl = withRoute("POST /api/auth/signout", withTenant(POST));
export { POST_impl as POST };
