/**
 * `/api/coupons` — one member's coupon wallet (seasons & awards plan S9).
 *
 * A coupon is an entitlement, not a ranked surface, so this is deliberately not
 * gated on `showCompetitive`; already-issued coupons also stay readable when
 * `couponsEnabled` is switched off (that switch only stops new issuance).
 *
 * Self is always allowed. A leader may read another member of the same
 * household; anyone else may only read their own. A restricted kid/tablet
 * session is treated the same way even when the person behind it is a parent.
 */
import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { canAuthor, isRestrictedSession, verifyAuth } from "@/lib/auth";
import { listCoupons } from "@/lib/awards/coupons";

const OWN_ONLY = "You can only view your own coupons";

async function GET(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const db = getDb();
    if (!db) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const requested = new URL(request.url).searchParams.get("userId") || auth.userId;

    if (requested !== auth.userId) {
      if (isRestrictedSession(auth) || !canAuthor(auth)) {
        return NextResponse.json({ error: OWN_ONLY }, { status: 403 });
      }
      const membership = await db
        .prepare(`SELECT id FROM memberships WHERE user_id = ? AND household_id = ?`)
        .get(requested, auth.householdId);
      if (!membership) {
        return NextResponse.json({ error: "Member not found" }, { status: 404 });
      }
    }

    return NextResponse.json({
      coupons: await listCoupons(auth.householdId, requested, db),
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Coupons GET failed");
    return NextResponse.json({ error: "Failed to fetch coupons" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/coupons", withTenant(GET));
export { GET_impl as GET };
