import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { canAuthor, verifyAuth } from "@/lib/auth";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { getMembershipFor } from "@/lib/membership";
import { MAX_BOOST_PCT } from "@/lib/points/score";

/**
 * Per-member boost percentage (points-economy plan §2.1, §3).
 *
 * Household-wide and leader-only. The cap is fixed at 35%; the column's check
 * constraint enforces it too, but validating here keeps a typo a 400 instead of
 * a 500 from Postgres.
 */
async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const targetUserId = (await params).userId;
    const membership = await getMembershipFor(targetUserId, auth.householdId);
    if (!membership) return NextResponse.json({ error: "Member not found" }, { status: 404 });

    const body = await request.json().catch(() => ({}));
    const boostPct = body?.boostPct;
    if (
      typeof boostPct !== "number" ||
      !Number.isInteger(boostPct) ||
      boostPct < 0 ||
      boostPct > MAX_BOOST_PCT
    ) {
      return NextResponse.json(
        { error: `boostPct must be an integer between 0 and ${MAX_BOOST_PCT}` },
        { status: 400 },
      );
    }

    const db = getDb();
    if (!db) return NextResponse.json({ error: "Database not available" }, { status: 503 });
    await db
      .prepare(`UPDATE memberships SET points_bonus_pct = ? WHERE id = ?`)
      .run(boostPct, membership.id);

    return NextResponse.json({ success: true, boostPct });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Member boost PUT failed");
    return NextResponse.json({ error: "Failed to update boost" }, { status: 500 });
  }
}

const PUT_impl = withRoute("PUT /api/household/members/[userId]/boost", withTenant(PUT));
export { PUT_impl as PUT };
