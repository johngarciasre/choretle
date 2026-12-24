/**
 * `GET /api/admin/requests` — request-forensics lookup (observability P2, O16).
 *
 * Handler-is-the-authority, like `/api/internal/tick`: deliberately **not**
 * wrapped in `withTenant`, because the read is cross-tenant by design (owner
 * connection). The middleware lets the exact path through without a Supabase
 * session; this handler re-verifies the signed `superadmin-session` cookie
 * itself — 401 when there is no credential, 403 for an invalid/tampered/other
 * role. No other auth path.
 *
 * Exactly one of `requestId` / `userId` is required.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  SUPERADMIN_COOKIE,
  verifySuperadminSession,
} from "@/lib/superadmin";
import { lookupByRequestId, lookupByUser } from "@/lib/requestForensics";
import { logRequestError } from "@/lib/logRequestError";
import { withRoute } from "@/lib/metrics";

const ROUTE = "GET /api/admin/requests";

/**
 * `NextRequest.cookies.get()` URL-decodes the value, but `signSuperadminSession`
 * signed the encoded payload. Re-encode the payload half so verification sees
 * the exact bytes that were signed; the signature itself is hex and carries no
 * encoding. (The `/api/auth/superadmin` GET reads the raw header for the same
 * reason.)
 */
function signedCookieValue(request: NextRequest): string | null {
  const decoded = request.cookies.get(SUPERADMIN_COOKIE)?.value;
  if (!decoded) return null;
  const dot = decoded.lastIndexOf(".");
  if (dot <= 0) return decoded;
  return `${encodeURIComponent(decoded.slice(0, dot))}.${decoded.slice(dot + 1)}`;
}

async function GET_impl(request: NextRequest) {
  const raw = signedCookieValue(request);
  if (!raw) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }
  if (!verifySuperadminSession(raw)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const params = request.nextUrl.searchParams;
  const requestId = params.get("requestId")?.trim() ?? "";
  const userId = params.get("userId")?.trim() ?? "";
  const hasRequestId = requestId.length > 0;
  const hasUserId = userId.length > 0;

  if (hasRequestId === hasUserId) {
    return NextResponse.json(
      { error: "Provide exactly one of requestId or userId" },
      { status: 400 },
    );
  }

  try {
    if (hasRequestId) {
      return NextResponse.json(await lookupByRequestId(requestId));
    }
    return NextResponse.json(await lookupByUser(userId));
  } catch (err) {
    logRequestError(request, err, "request forensics lookup failed", ROUTE);
    return NextResponse.json({ error: "Lookup failed" }, { status: 500 });
  }
}

export const GET = withRoute("GET /api/admin/requests", GET_impl);
