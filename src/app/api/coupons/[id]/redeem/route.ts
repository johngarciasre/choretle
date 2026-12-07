/**
 * `/api/coupons/[id]/redeem` — the holder redeems, a leader voids
 * (seasons & awards plan S9).
 *
 * Both actions are the same write (`used_at` + `used_by`); the action is echoed
 * back so the wallet can say who acted. A leader may act on any coupon in the
 * household, a holder only on their own. A restricted kid session is a valid
 * holder and is allowed to redeem its own coupon.
 */
import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { canAuthor, verifyAuth } from "@/lib/auth";
import { getCoupon, redeemCoupon } from "@/lib/awards/coupons";

const OWN_ONLY = "You can only redeem your own coupons";

async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const db = getDb();
    if (!db) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const body = (await request.json().catch(() => ({}))) as {
      action?: unknown;
    } | null;
    const action = body?.action ?? "redeem";
    if (action !== "redeem" && action !== "void") {
      return NextResponse.json(
        { error: 'action must be "redeem" or "void"' },
        { status: 400 },
      );
    }

    const couponId = (await params).id;
    const coupon = await getCoupon(auth.householdId, couponId, db);
    if (!coupon) {
      return NextResponse.json({ error: "Coupon not found" }, { status: 404 });
    }

    const isHolder = coupon.userId === auth.userId;
    if (!isHolder && !canAuthor(auth)) {
      return NextResponse.json({ error: OWN_ONLY }, { status: 403 });
    }

    const result = await redeemCoupon(auth.householdId, couponId, auth.userId, db);
    if (result.status === "missing") {
      return NextResponse.json({ error: "Coupon not found" }, { status: 404 });
    }
    if (result.status === "already_used") {
      return NextResponse.json(
        { error: "This coupon has already been used" },
        { status: 409 },
      );
    }

    const updated = await getCoupon(auth.householdId, couponId, db);
    return NextResponse.json({
      success: true,
      coupon: {
        id: couponId,
        usedAt: updated?.usedAt ?? null,
        usedBy: updated?.usedBy ?? null,
        action,
      },
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Coupon redeem failed");
    return NextResponse.json({ error: "Failed to redeem coupon" }, { status: 500 });
  }
}

const POST_impl = withRoute("POST /api/coupons/[id]/redeem", withTenant(POST));
export { POST_impl as POST };
