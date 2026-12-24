import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb, withTx } from "@/db";
import { verifyAuth, canAuthor } from "@/lib/auth";
import { error } from "@/lib/logger.server";
import { reconcileOrNone } from "@/lib/reconcile";

/**
 * Per-(slate task, user) points adjustments (points-economy plan §2.1).
 *
 * One row per pair, persistent across occurrences. `null` deletes the row and a
 * number upserts it. A successful write reconciles today's list — exactly like
 * the tasks route — so an untouched `todo` job takes the new price now instead
 * of tomorrow (D7).
 */

interface AdjustmentInput {
  slateTaskId: string;
  userId: string;
  adjustment: number | null;
}

/**
 * The stored adjustments for a slate, so the editor can render current values.
 * Leader-only, like the write; an empty array means nothing is adjusted yet.
 */
async function GET(request: NextRequest, { params }: { params: Promise<{ slateId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!canAuthor(auth)) return NextResponse.json({ error: "Parent access required" }, { status: 403 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const slateId = (await params).slateId;
    if (
      !(await rawDb
        .prepare(`SELECT id FROM slates WHERE id = ? AND household_id = ?`)
        .get(slateId, auth.householdId))
    ) {
      return NextResponse.json({ error: "Slate not found" }, { status: 404 });
    }

    const rows = (await rawDb
      .prepare(
        `SELECT a.slate_task_id, a.user_id, a.adjustment
           FROM slate_task_user_adjustments a
           JOIN slate_tasks st ON st.id = a.slate_task_id
          WHERE st.slate_id = ?
          ORDER BY a.slate_task_id, a.user_id`,
      )
      .all(slateId)) as any[];

    return NextResponse.json(
      (rows || []).map((row) => ({
        slateTaskId: row.slate_task_id,
        userId: row.user_id,
        adjustment: row.adjustment,
      })),
    );
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Slate adjustments GET failed");
    return NextResponse.json({ error: "Failed to fetch adjustments" }, { status: 500 });
  }
}

async function PUT(request: NextRequest, { params }: { params: Promise<{ slateId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const slateId = (await params).slateId;
    if (
      !(await rawDb
        .prepare(`SELECT id FROM slates WHERE id = ? AND household_id = ?`)
        .get(slateId, auth.householdId))
    ) {
      return NextResponse.json({ error: "Slate not found" }, { status: 404 });
    }

    const body = await request.json().catch(() => null);
    const adjustments = (body as any)?.adjustments;
    if (!Array.isArray(adjustments)) {
      return NextResponse.json({ error: "adjustments must be an array" }, { status: 400 });
    }

    const parsed: AdjustmentInput[] = [];
    for (const item of adjustments) {
      if (!item || typeof item !== "object") {
        return NextResponse.json({ error: "Each adjustment must be an object" }, { status: 400 });
      }
      const { slateTaskId, userId, adjustment } = item as any;
      if (typeof slateTaskId !== "string" || typeof userId !== "string") {
        return NextResponse.json(
          { error: "slateTaskId and userId are required" },
          { status: 400 },
        );
      }
      if (adjustment !== null && !(typeof adjustment === "number" && Number.isFinite(adjustment))) {
        return NextResponse.json(
          { error: "adjustment must be null or a finite number" },
          { status: 400 },
        );
      }
      if (adjustment !== null && !Number.isInteger(adjustment)) {
        return NextResponse.json({ error: "adjustment must be an integer" }, { status: 400 });
      }

      const slateTask = await rawDb
        .prepare(`SELECT id FROM slate_tasks WHERE id = ? AND slate_id = ?`)
        .get(slateTaskId, slateId);
      if (!slateTask) {
        return NextResponse.json(
          { error: "Each slateTaskId must belong to this slate" },
          { status: 400 },
        );
      }

      const member = await rawDb
        .prepare(`SELECT user_id FROM memberships WHERE user_id = ? AND household_id = ?`)
        .get(userId, auth.householdId);
      if (!member) {
        return NextResponse.json(
          { error: "Each userId must be a member of this household" },
          { status: 400 },
        );
      }

      parsed.push({ slateTaskId, userId, adjustment });
    }

    await withTx(async (tx) => {
      const del = await tx.prepare(
        `DELETE FROM slate_task_user_adjustments WHERE slate_task_id = ? AND user_id = ?`,
      );
      const upsert = await tx.prepare(
        `INSERT INTO slate_task_user_adjustments (slate_task_id, user_id, adjustment)
         VALUES (?, ?, ?)
         ON CONFLICT (slate_task_id, user_id) DO UPDATE SET adjustment = excluded.adjustment`,
      );
      for (const row of parsed) {
        if (row.adjustment === null) {
          await del.run(row.slateTaskId, row.userId);
        } else {
          await upsert.run(row.slateTaskId, row.userId, row.adjustment);
        }
      }
    });

    return NextResponse.json({
      success: true,
      reconcile: await reconcileOrNone(auth.householdId, slateId),
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Slate adjustments PUT failed");
    return NextResponse.json({ error: "Failed to update adjustments" }, { status: 500 });
  }
}

const PUT_impl = withRoute("PUT /api/slates/[slateId]/adjustments", withTenant(PUT));
export { PUT_impl as PUT };
const GET_impl = withRoute("GET /api/slates/[slateId]/adjustments", withTenant(GET));
export { GET_impl as GET };
