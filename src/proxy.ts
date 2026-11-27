import { NextRequest, NextResponse } from "next/server";
import { applySupabaseCookies, getSupabaseMiddlewareClient, type SupabaseCookie } from "@/lib/supabase";
import { getDevUserFromRequest, createDevSession, setDevSessionCookie } from "@/lib/dev-auth";
import { withRequestId } from "@/lib/requestId";

const PUBLIC_ROUTES = [
  "/_next/static",
  "/_next/image",
  "/favicon.ico",
  "/manifest.json",
  "/apple-touch-icon.png",
  // Adult sign-in / sign-up screen: must stay reachable without a session in
  // production mode so unauthenticated redirects do not loop.
  "/auth/signin",
  // PIN sign-in screens: no session yet, and the picker must render before one exists.
  "/profiles",
  "/enroll",
];

const PUBLIC_API_ROUTES = [
  "/api/auth/signin",
  "/api/auth/signup",
  "/api/auth/signout",
  "/api/auth/websudo",
  // Picker tablets and PIN sign-in carry their own session cookie; verifyAuth
  // and verifyPicker resolve it inside the handler.
  "/api/auth/profiles",
  "/api/auth/kid",
  "/api/auth/touch",
  "/api/auth/enroll/consume",
  // The operator must be able to POST the superadmin password without a Supabase
  // session. `startsWith` also covers its `/signout` child; the handler decides.
  "/api/auth/superadmin",
];

/**
 * Public API routes matched by exact pathname only, so sibling prefixes like
 * `/api/metrics-probe` or `/api/admin/requests-probe` cannot bypass auth.
 */
const EXACT_PUBLIC_API_ROUTES = [
  // Authenticates with a shared secret header, not a session: it exists for a
  // CronJob and for forcing a tick by hand. The handler refuses without it.
  "/api/internal/tick",
  // Public by exact path so a waiting tablet can request a pairing code without
  // exposing `/api/auth/enroll/pair/approve`, which stays parent-authenticated.
  "/api/auth/enroll/pair",
  // The handler re-verifies the superadmin session itself and 403s otherwise.
  "/api/admin/requests",
  // Prometheus exposition: public-by-design (counters/histograms/gauges only),
  // authn/authz at the ingress (O8).
  "/api/metrics",
];

/**
 * API routes that work both authenticated (forwarding verified adult identity
 * headers from Supabase/dev) and unauthenticated/picker (never redirecting to
 * `/auth/signin`, and never auto-creating a random dev session).
 */
const OPTIONAL_AUTH_API_ROUTES = [
  "/api/auth/me",
  // Kiosk payloads are read-only and available to either a picker tablet or a
  // signed-in household adult (e.g. the Reports -> Wallboard tab).
  "/api/kiosk",
];

/**
 * Cookies that identify a PIN session or an enrolled tablet. Middleware runs on
 * the edge and cannot read the sessions table, so their presence only means
 * "let the request through and let the handler decide".
 *
 * `superadmin-session` is signed (HMAC) but only the Node handler can verify it;
 * the edge treats its presence the same way, so the `/admin` page is reachable
 * to a holder and the route/page still re-verifies. A request with no credential
 * at all still falls through to the signin redirect below.
 */
const SESSION_COOKIES = ["cs-kid", "cs-tablet", "cs-device", "__Host-cs-kid", "__Host-cs-tablet", "__Host-cs-device", "superadmin-session"];

function hasSessionCookie(request: NextRequest): boolean {
  return SESSION_COOKIES.some((name) => !!request.cookies.get(name)?.value);
}

/**
 * Identity lives in these headers, and every route trusts them. A client must
 * never be able to supply them itself, so on routes that skip session checks
 * the incoming values are removed before the handler sees the request.
 */
const AUTH_HEADERS = ["x-user-id", "x-email", "x-role", "x-household-id"];

const WEBSUDO_COOKIE = "webserversudo-session";

/** Public route without trusting any client-supplied identity headers. */
function passthroughWithoutAuthHeaders(request: NextRequest): NextResponse {
  return withRequestId(request, (requestHeaders) => {
    for (const header of AUTH_HEADERS) requestHeaders.delete(header);
    const response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set("x-middleware-test", "running");
    return response;
  });
}

interface AuthHeaders {
  userId: string;
  email: string;
  role: string;
  householdId: string;
}

function hasSupabaseConfig(): boolean {
  return !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

function isDevMode(): boolean {
  return process.env.AUTH_MODE === "dev";
}

async function getSessionFromSupabase(
  request: NextRequest,
  pendingCookies: SupabaseCookie[],
) {
  if (!hasSupabaseConfig()) return null;

  try {
    const supabase = await getSupabaseMiddlewareClient(request, pendingCookies);
    return await supabase.auth.getSession();
  } catch {
    return null;
  }
}

/**
 * Verify a websudo elevation cookie. Returns the payload, or null.
 * Refuses to verify without WEBSUDO_SECRET — there is no default secret.
 */
async function readWebsudoAuth(request: NextRequest): Promise<Record<string, unknown> | null> {
  const secret = process.env.WEBSUDO_SECRET;
  if (!secret) return null;

  const cookieHeader = request.headers.get("cookie") || "";
  const setCookie = cookieHeader.split(";").find((c) => c.includes(WEBSUDO_COOKIE));
  if (!setCookie) return null;

  try {
    const value = setCookie.replace(`${WEBSUDO_COOKIE}=`, "").trim();
    const dot = value.lastIndexOf(".");
    if (dot <= 0) return null;

    const json = value.slice(0, dot);
    const hash = value.slice(dot + 1);
    const payload = JSON.parse(json);
    if (Date.now() >= payload.exp) return null;

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(json));
    const expectedHash = Array.from(new Uint8Array(signature))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    if (hash.length !== expectedHash.length) return null;
    let diff = 0;
    for (let i = 0; i < hash.length; i++) {
      diff |= hash.charCodeAt(i) ^ expectedHash.charCodeAt(i);
    }
    return diff === 0 ? payload : null;
  } catch {
    return null;
  }
}

function setNoCacheHeaders(response: NextResponse): void {
  response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Expires", "0");
}

/**
 * Build a response that carries the auth identity to the route handler.
 * Next.js only forwards headers to handlers when they are set on the
 * request passed to NextResponse.next({ request }), not on the response.
 */
function nextWithAuth(request: NextRequest, auth: AuthHeaders): NextResponse {
  return withRequestId(request, (requestHeaders) => {
    requestHeaders.set("x-user-id", auth.userId);
    requestHeaders.set("x-email", auth.email);
    requestHeaders.set("x-role", auth.role);
    requestHeaders.set("x-household-id", auth.householdId || request.cookies.get("ch-household")?.value || "");

    const response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set("x-middleware-test", "running");
    setNoCacheHeaders(response);
    return response;
  });
}

export async function proxy(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const pathname = requestUrl.pathname;

  // ─── Check if route is public ────────────────────────────────────────
  const isPublicRoute = PUBLIC_ROUTES.some((route) => pathname.startsWith(route));
  const isPublicApiRoute =
    PUBLIC_API_ROUTES.some((route) => pathname.startsWith(route)) ||
    EXACT_PUBLIC_API_ROUTES.includes(pathname);
  const isOptionalAuthApiRoute = OPTIONAL_AUTH_API_ROUTES.some((route) => pathname.startsWith(route));

  if (isPublicRoute || isPublicApiRoute) {
    return passthroughWithoutAuthHeaders(request);
  }

  // ─── Production Mode: Verify Supabase session and set auth headers ──
  if (!isDevMode()) {
    const websudo = await readWebsudoAuth(request);
    if (websudo) {
      return nextWithAuth(request, {
        userId: String(websudo.userId || ""),
        email: String(websudo.email || ""),
        role: "superadmin",
        householdId: "",
      });
    }

    const pendingCookies: SupabaseCookie[] = [];
    const result = await getSessionFromSupabase(request, pendingCookies);

    if (result?.data?.session) {
      const user = result.data.session.user;

      if (pathname === "/") {
        return withRequestId(request, () => {
          const redirect = NextResponse.redirect(new URL("/household", request.url));
          setNoCacheHeaders(redirect);
          return applySupabaseCookies(redirect, pendingCookies);
        });
      }

      // householdId and the authoritative role are resolved from the database by
      // verifyAuth().
      return applySupabaseCookies(
        nextWithAuth(request, {
          userId: user?.id || "",
          email: user?.email || "",
          role: (user?.user_metadata?.role as string) || "child",
          householdId: "",
        }),
        pendingCookies,
      );
    }

    // No Supabase session — optional-auth endpoints (`/api/auth/me`, `/api/kiosk`),
    // exact public landing page `/`, and PIN/picker cookie holders pass through
    // with forged auth headers stripped.
    if (pathname === "/" || isOptionalAuthApiRoute || hasSessionCookie(request)) {
      return applySupabaseCookies(passthroughWithoutAuthHeaders(request), pendingCookies);
    }

    // No valid session — redirect to signin
    return withRequestId(request, () => {
      const redirect = NextResponse.redirect(new URL("/auth/signin", request.url));
      setNoCacheHeaders(redirect);
      return applySupabaseCookies(redirect, pendingCookies);
    });
  }

  // ─── Dev Mode: Check or auto-create dev session cookie ──────────────
  // A PIN session or picker tablet wins over the dev auto-login; otherwise the
  // auto-created identity would shadow the kid cookie on every request.
  if (hasSessionCookie(request)) {
    return passthroughWithoutAuthHeaders(request);
  }

  let devUser = await getDevUserFromRequest(request);
  if (!devUser && pathname === "/") {
    return passthroughWithoutAuthHeaders(request);
  }
  if (isOptionalAuthApiRoute) {
    if (!devUser) return passthroughWithoutAuthHeaders(request);
    return nextWithAuth(request, {
      userId: devUser.id,
      email: devUser.email,
      role: devUser.role,
      householdId: devUser.householdId || "",
    });
  }

  let newSession = null;

  if (!devUser) {
    // Auto-login: create a fresh random identity on first visit (e.g. after server restart).
    newSession = createDevSession();
    devUser = newSession.user;
  }

  // Redirect dev users from landing page to dashboard or household setup
  if (pathname === "/") {
    const redirectUrl = devUser.householdId ? "/dashboard" : "/household";
    const redirect = NextResponse.redirect(new URL(redirectUrl, request.url));
    setNoCacheHeaders(redirect);
    if (newSession) await setDevSessionCookie(redirect.headers, newSession);
    return withRequestId(request, () => redirect);
  }

  // Set user headers for protected routes (also auth pages, so they can render)
  const response = nextWithAuth(request, {
    userId: devUser.id,
    email: devUser.email,
    role: devUser.role,
    householdId: devUser.householdId || "",
  });

  if (newSession) {
    await setDevSessionCookie(response.headers, newSession);
  }

  return response;
}

export const config = {
  matcher: "/(.*)",
};
