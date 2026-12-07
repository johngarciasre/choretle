import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { verifyAuth, canAuthor } from "@/lib/auth";
import { error } from "@/lib/logger.server";
import { getHouseholdTimezone } from "@/lib/db/service";
import { todayIn } from "@/lib/schedule";
import { detectSlateTaskConflicts, type SlateTaskConflict } from "@/lib/slateConflicts";
import { reconcileOrNone } from "@/lib/reconcile";

/**
 * Same-day duplicates warn, never block (D24). Detection is additive: a broken
 * detector must not turn a leader's save into a 500.
 */
async function conflictsOrNone(
  householdId: string,
  slateId: string,
): Promise<{ checkedOn: string | null; conflicts: SlateTaskConflict[] }> {
  try {
    const today = todayIn(await getHouseholdTimezone(householdId));
    const { day, conflicts } = await detectSlateTaskConflicts(householdId, slateId, today);
    return { checkedOn: day, conflicts };
  } catch (err) {
    error({ err: String(err) }, "Slate conflict detection failed");
    return { checkedOn: null, conflicts: [] };
  }
}

async function PUT(request: NextRequest, { params }: { params: Promise<{ slateId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const rawDb = getDb();
    if (!rawDb) {
      return NextResponse.json({ error: "Database not available" }, { status: 503 });
    }

    const slateId = (await params).slateId;
    if (!await rawDb.prepare(`SELECT id FROM slates WHERE id = ? AND household_id = ?`).get(slateId, auth.householdId)) {
      return NextResponse.json({ error: "Slate not found" }, { status: 404 });
    }

    const body = await request.json();
    const { explicitTaskIds, autoIncludeTagIds, pointsOverrides } = body as {
      explicitTaskIds?: string[];
      autoIncludeTagIds?: string[];
      pointsOverrides?: Record<string, number | null>;
    };

    // A per-task override is optional. `null` inherits the task points and `0`
    // is an explicit zero, so presence is what decides whether to write it.
    if (pointsOverrides !== undefined) {
      if (pointsOverrides === null || typeof pointsOverrides !== "object" || Array.isArray(pointsOverrides)) {
        return NextResponse.json({ error: "pointsOverrides must be an object" }, { status: 400 });
      }
      for (const [taskId, value] of Object.entries(pointsOverrides)) {
        if (!(explicitTaskIds || []).includes(taskId)) {
          return NextResponse.json(
            { error: "pointsOverrides keys must be explicit task ids" },
            { status: 400 },
          );
        }
        if (value !== null && !(typeof value === "number" && Number.isFinite(value))) {
          return NextResponse.json(
            { error: "pointsOverrides values must be null or finite numbers" },
            { status: 400 },
          );
        }
      }
    }

    // Every referenced task/tag must belong to the same household.
    for (const taskId of explicitTaskIds || []) {
      if (!await rawDb.prepare(`SELECT id FROM tasks WHERE id = ? AND household_id = ?`).get(taskId, auth.householdId)) {
        return NextResponse.json({ error: "Task not found" }, { status: 404 });
      }
    }
    for (const tagId of autoIncludeTagIds || []) {
      if (!await rawDb.prepare(`SELECT id FROM tags WHERE id = ? AND household_id = ?`).get(tagId, auth.householdId)) {
        return NextResponse.json({ error: "Tag not found" }, { status: 404 });
      }
    }

    // Diff the membership instead of deleting and re-inserting it. Ids are
    // order-independent (`stask-<slate>-<task>`), so a reorder must leave every
    // row — and the jobs that point at it — exactly where it was. A delete-all
    // would look to reconcile like the slate became entirely different work.
    if (explicitTaskIds) {
      const desired = explicitTaskIds.filter((taskId, index, all) => all.indexOf(taskId) === index);
      const desiredSet = new Set(desired);

      const existing = await rawDb
        .prepare(`SELECT id, task_id FROM slate_tasks WHERE slate_id = ?`)
        .all(slateId) as any[];
      const existingByTask = new Set(existing.map((row: any) => row.task_id));

      const deleteStmt = await rawDb.prepare(`DELETE FROM slate_tasks WHERE slate_id = ? AND task_id = ?`);
      const deleteAdjustmentsStmt = await rawDb.prepare(
        `DELETE FROM slate_task_user_adjustments WHERE slate_task_id = ?`,
      );
      const insertStmt = await rawDb.prepare(
        `INSERT INTO slate_tasks (id, slate_id, task_id, points_override, "order") VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (slate_id, task_id) DO NOTHING`,
      );
      const orderStmt = await rawDb.prepare(
        `UPDATE slate_tasks SET "order" = ? WHERE slate_id = ? AND task_id = ?`,
      );
      const overrideStmt = await rawDb.prepare(
        `UPDATE slate_tasks SET points_override = ? WHERE slate_id = ? AND task_id = ?`,
      );
      const overridePresent = (taskId: string): boolean =>
        pointsOverrides !== undefined &&
        pointsOverrides !== null &&
        Object.prototype.hasOwnProperty.call(pointsOverrides, taskId);
      const overrideValue = (taskId: string): number | null => {
        const value = pointsOverrides![taskId];
        return value === null ? null : Math.trunc(value);
      };

      for (const row of existing) {
        if (!desiredSet.has(row.task_id)) {
          // The adjustment table has no FK: delete its rows while the slate-task
          // id is still known, or they leak forever.
          await deleteAdjustmentsStmt.run(row.id);
          await deleteStmt.run(slateId, row.task_id);
        }
      }

      let order = 0;
      for (const taskId of desired) {
        if (existingByTask.has(taskId)) {
          // Existing row: its position moves, and its override only changes when
          // the request named it — a reorder must not clear it.
          await orderStmt.run(order, slateId, taskId);
          if (overridePresent(taskId)) {
            await overrideStmt.run(overrideValue(taskId), slateId, taskId);
          }
        } else {
          const initialOverride = overridePresent(taskId) ? overrideValue(taskId) : null;
          await insertStmt.run(`stask-${slateId}-${taskId}`, slateId, taskId, initialOverride, order);
        }
        order += 1;
      }
    }

    // Update auto-include tag associations
    await rawDb.prepare(`DELETE FROM slate_tags WHERE slate_id = ?`).run(slateId);
    if (autoIncludeTagIds && autoIncludeTagIds.length > 0) {
      const insertTagStmt = await rawDb.prepare(
        `INSERT INTO slate_tags (id, slate_id, tag_id) VALUES (?, ?, ?)`
      );
      for (const tagId of autoIncludeTagIds) {
        // Awaited: reconcile below reads `slate_tags` through a different pooled
        // connection, so an un-awaited insert could still be in flight when the
        // task set is resolved — and a rejection here surfaced as an unhandled
        // rejection rather than a failed save.
        await insertTagStmt.run(`stag-${slateId}-${tagId}`, slateId, tagId);
      }
    }

    return NextResponse.json({
      success: true,
      // D7: the task set is what the list is made of, so this is the edit that
      // most needs to reach today rather than tomorrow.
      reconcile: await reconcileOrNone(auth.householdId, slateId),
      ...(await conflictsOrNone(auth.householdId, slateId)),
    });
  } catch (err) {
    const errMsg = String(err);
    error({ err: errMsg }, "Slate tasks PUT failed");
    return NextResponse.json({ error: `Failed to update slate tasks: ${errMsg}` }, { status: 500 });
  }
}

async function GET(request: NextRequest, { params }: { params: Promise<{ slateId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const rawDb = getDb();
    if (!rawDb) {
      return NextResponse.json({ error: "Database not available" }, { status: 503 });
    }

    const slateId = (await params).slateId;
    if (!await rawDb.prepare(`SELECT id FROM slates WHERE id = ? AND household_id = ?`).get(slateId, auth.householdId)) {
      return NextResponse.json({ error: "Slate not found" }, { status: 404 });
    }

    // Get explicit tasks for this slate using raw SQL
    const slateTasks = await rawDb.prepare(`
      SELECT st.id as slate_task_id, st.task_id, st.points_override, t.id as task_id,
             t.name, t.description, t.points as task_points
      FROM slate_tasks st
      LEFT JOIN tasks t ON st.task_id = t.id
      WHERE st.slate_id = ?
      ORDER BY st."order"
    `).all(slateId) as any[];

    const explicitTaskIds = slateTasks.map((st: any) => st.task_id);

    // Get auto-include tag associations
    const slateTags = await rawDb.prepare(
      `SELECT tag_id FROM slate_tags WHERE slate_id = ?`
    ).all(slateId) as any[];
    const autoIncludeTagIds = (slateTags || []).map((t: any) => t.tag_id);

    return NextResponse.json({
      tasks: slateTasks.map((st: any) => ({
        id: st.task_id,
        // The adjustments table keys on the slate-task row, so the editor needs
        // it alongside the task id.
        slateTaskId: st.slate_task_id,
        name: st.name,
        description: st.description,
        // Resolved for display, raw for the editor: a `null` override inherits,
        // a `0` override is an explicit zero.
        points: st.points_override ?? st.task_points ?? 0,
        pointsOverride: st.points_override ?? null,
        tagIds: [],
      })),
      explicitTaskIds,
      autoIncludeTagIds,
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Slate tasks GET failed");
    return NextResponse.json({ error: "Failed to fetch slate tasks" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/slates/[slateId]/tasks", withTenant(GET));
export { GET_impl as GET };
const PUT_impl = withRoute("PUT /api/slates/[slateId]/tasks", withTenant(PUT));
export { PUT_impl as PUT };
