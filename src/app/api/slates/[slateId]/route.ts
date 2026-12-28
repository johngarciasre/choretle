import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { verifyAuth, canAuthor } from "@/lib/auth";
import { error } from "@/lib/logger.server";
import { normaliseAssignmentMode } from "@/lib/slateMode";
import { reconcileOrNone } from "@/lib/reconcile";

async function ownedSlate(rawDb: any, slateId: string, householdId: string): Promise<any> {
  return await rawDb.prepare(`SELECT * FROM slates WHERE id = ? AND household_id = ?`).get(slateId, householdId);
}

function normalize(slate: any) {
  return {
    id: slate.id,
    name: slate.name,
    description: slate.description,
    roomLocation: slate.room_location,
    frequency: slate.frequency,
    interval: slate.interval,
    schedule: slate.schedule,
    assignmentMode: slate.assignment_mode || "rotate",
    defaultDueDateOffset: slate.default_due_date_offset ?? 0,
    isActive: slate.is_active === 1 || slate.is_active === true,
  };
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

    const slate = await ownedSlate(rawDb, (await params).slateId, auth.householdId);
    if (!slate) {
      return NextResponse.json({ error: "Slate not found" }, { status: 404 });
    }

    return NextResponse.json(normalize(slate));
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Slate GET failed");
    return NextResponse.json({ error: "Failed to fetch slate" }, { status: 500 });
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
    const existing = await ownedSlate(rawDb, slateId, auth.householdId);
    if (!existing) {
      return NextResponse.json({ error: "Slate not found" }, { status: 404 });
    }

    const body = await request.json();
    const { name, description, roomLocation, frequency, interval, schedule, assignmentMode, defaultDueDateOffset, isActive } = body;

    // An omitted field keeps the stored value. `JSON.stringify(undefined)` is
    // `undefined`, so a rename-only PUT used to null the schedule — silently
    // turning a Tue/Fri slate into a legacy-frequency one that looks due today.
    const scheduleStr = schedule === undefined
      ? existing.schedule ?? null
      : (typeof schedule === "string" ? schedule : JSON.stringify(schedule));
    // The column list is explicit: a field it does not name is silently dropped.
    // An absent mode keeps the slate's current one instead of resetting it.
    const mode = normaliseAssignmentMode(assignmentMode ?? existing.assignment_mode);
    // Same for the due-date offset: an omitted field used to reach the driver as
    // `undefined` and fail the whole update with a 500.
    const dueOffset = defaultDueDateOffset ?? existing.default_due_date_offset ?? 0;

    const nextName = name !== undefined ? name : existing.name;
    const nextDesc = description !== undefined ? (description || null) : (existing.description ?? null);
    const nextRoom = roomLocation !== undefined ? (roomLocation || null) : (existing.room_location ?? null);
    const nextFreq = frequency !== undefined ? frequency : (existing.frequency ?? "weekly");
    const nextInterval = interval !== undefined ? interval : (existing.interval ?? 1);
    const nextActive = isActive !== undefined
      ? (isActive !== false ? 1 : 0)
      : (existing.is_active === 1 || existing.is_active === true ? 1 : 0);

    await rawDb.prepare(
      `UPDATE slates SET name = ?, description = ?, room_location = ?, frequency = ?, interval = ?, schedule = ?, assignment_mode = ?, default_due_date_offset = ?, is_active = ? WHERE id = ? AND household_id = ?`
    ).run(nextName, nextDesc, nextRoom, nextFreq, nextInterval, scheduleStr || null, mode, dueOffset, nextActive, slateId, auth.householdId);

    const updated = await ownedSlate(rawDb, slateId, auth.householdId);

    // D7: a valid edit reconciles today's list synchronously. The schedule, the
    // mode and the active flag can all change whether today is an occurrence, so
    // this runs after the write and returns what it changed for the UI to confirm.
    const reconcile = await reconcileOrNone(auth.householdId, slateId);

    return NextResponse.json({ ...normalize(updated), reconcile });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Slate PUT failed");
    return NextResponse.json({ error: "Failed to update slate" }, { status: 500 });
  }
}

async function DELETE(request: NextRequest, { params }: { params: Promise<{ slateId: string }> }) {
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
    if (!await ownedSlate(rawDb, slateId, auth.householdId)) {
      return NextResponse.json({ error: "Slate not found" }, { status: 404 });
    }

    // Delete associated entries first (no FK cascades in the SQLite schema)
    // Adjustments have no FK at all, so their rows are removed while the
    // slate-task ids still exist.
    await rawDb.prepare(
      `DELETE FROM slate_task_user_adjustments
        WHERE slate_task_id IN (SELECT id FROM slate_tasks WHERE slate_id = ?)`,
    ).run(slateId);
    await rawDb.prepare(`DELETE FROM slate_tasks WHERE slate_id = ?`).run(slateId);
    await rawDb.prepare(`DELETE FROM slate_tags WHERE slate_id = ?`).run(slateId);
    await rawDb.prepare(`DELETE FROM rotations WHERE slate_id = ?`).run(slateId);
    await rawDb.prepare(`DELETE FROM slates WHERE id = ? AND household_id = ?`).run(slateId, auth.householdId);

    return NextResponse.json({ success: true });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Slate DELETE failed");
    return NextResponse.json({ error: "Failed to delete slate" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/slates/[slateId]", withTenant(GET));
export { GET_impl as GET };
const PUT_impl = withRoute("PUT /api/slates/[slateId]", withTenant(PUT));
export { PUT_impl as PUT };
const DELETE_impl = withRoute("DELETE /api/slates/[slateId]", withTenant(DELETE));
export { DELETE_impl as DELETE };
