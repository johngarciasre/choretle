import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { canAuthor, verifyAuth } from "@/lib/auth";
import { getMembershipFor } from "@/lib/membership";
import { forgivePoints, type ForgivenessType } from "@/lib/points/forgiveness";
import { error } from "@/lib/logger.server";

/**
 * Leader-only amnesty / forgiveness for one member of the leader's household.
 *
 * `amount: 0` wipes debt only to zero (amnesty); `-1` forgives all outstanding
 * debt and a positive integer forgives that much. Full/partial forgiveness
 * requires the household setting; amnesty is always available. The helper
 * allocates against uncovered negative rows, so a second call cannot refund the
 * same debt twice.
 */
async function POST(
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
    if (!await getMembershipFor(targetUserId, auth.householdId)) {
      return NextResponse.json({ error: "Member not found" }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const amount = body?.amount;
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount < -1) {
      return NextResponse.json(
        { error: "amount must be 0, -1, or a positive integer" },
        { status: 400 },
      );
    }

    const rawType = body?.type;
    if (rawType !== undefined && rawType !== null && rawType !== "lost" && rawType !== "undos") {
      return NextResponse.json(
        { error: 'type must be "lost", "undos", or null' },
        { status: 400 },
      );
    }
    const type: ForgivenessType = rawType ?? null;

    const result = await forgivePoints({
      householdId: auth.householdId,
      userId: targetUserId,
      type,
      amount,
      actorId: auth.userId,
    });

    if (result.reason === "points_disabled") {
      return NextResponse.json(
        { error: "Points are turned off for this household" },
        { status: 409 },
      );
    }
    if (result.reason === "full_forgiveness_disabled") {
      return NextResponse.json(
        { error: "Full forgiveness is disabled for this household" },
        { status: 403 },
      );
    }
    if (result.reason === "no_outstanding") {
      return NextResponse.json({ error: "There is no outstanding debt to forgive" }, { status: 400 });
    }
    if (result.reason) {
      return NextResponse.json({ error: "Could not forgive points" }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      refund: result.refund,
      balance: result.balance,
      type: result.type,
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Points forgiveness failed");
    return NextResponse.json({ error: "Failed to forgive points" }, { status: 500 });
  }
}

const POST_impl = withRoute("POST /api/members/[userId]/points/forgiveness", withTenant(POST));
export { POST_impl as POST };
