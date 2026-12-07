import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { verifyAuth, canAuthor } from "@/lib/auth";
import { reconcileOrNone } from "@/lib/reconcile";

async function DELETE(request: NextRequest, { params }: { params: Promise<{ rotationId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const rotationId = (await params).rotationId;
    // Read the slate before the delete: afterwards the row that names it is gone.
    const rotation = await rawDb.prepare(
      `SELECT id, slate_id FROM rotations WHERE id = ? AND slate_id IN (SELECT id FROM slates WHERE household_id = ?)`
    ).get(rotationId, auth.householdId) as any;

    const result = await rawDb.prepare(
      `DELETE FROM rotations WHERE id = ? AND slate_id IN (SELECT id FROM slates WHERE household_id = ?)`
    ).run(rotationId, auth.householdId);

    if (result.changes === 0) return NextResponse.json({ error: "Rotation not found" }, { status: 404 });

    // D7: the cast shrank, so today's owner may have to move (§8 step 3).
    return NextResponse.json({
      success: true,
      reconcile: await reconcileOrNone(auth.householdId, rotation?.slate_id),
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Rotation DELETE failed");
    return NextResponse.json({ error: "Failed to delete rotation" }, { status: 500 });
  }
}

const DELETE_impl = withRoute("DELETE /api/rotations/[rotationId]", withTenant(DELETE));
export { DELETE_impl as DELETE };
