import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { verifyAuth, canAuthor } from "@/lib/auth";

async function GET(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const teams = await rawDb.prepare(`SELECT * FROM teams WHERE household_id = ?`).all(auth.householdId) as any[];
    const teamsWithMembers: any[] = [];
    for (const team of teams || []) {
      const members = await rawDb.prepare(
        `SELECT tm.*, u.name as user_name, u.avatar_url FROM team_members tm LEFT JOIN users u ON tm.user_id = u.id WHERE tm.team_id = ?`
      ).all(team.id) as any[];
      teamsWithMembers.push({ ...team, members: members || [] });
    }
    return NextResponse.json({ ok: true, teams: teamsWithMembers });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Teams GET failed");
    return NextResponse.json({ error: "Failed to fetch teams" }, { status: 500 });
  }
}

async function POST(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const body = await request.json();
    const { name } = body;
    if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const now = new Date().toISOString();
    const teamId = `team-${crypto.randomUUID()}`;
    await rawDb.prepare(
      `INSERT INTO teams (id, household_id, name, logo_url, created_at) VALUES (?, ?, ?, ?, ?)`
    ).run(teamId, auth.householdId, name, null, now);

    const result = await rawDb.prepare(`SELECT * FROM teams WHERE id = ?`).get(teamId) as any;
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Teams POST failed");
    return NextResponse.json({ error: "Failed to create team" }, { status: 500 });
  }
}

async function PUT(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const body = await request.json();
    const { id, name, teamId } = body;
    const targetId = id || teamId;
    if (!targetId) return NextResponse.json({ error: "id is required" }, { status: 400 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    // teams has no updated_at column.
    const owned = await rawDb.prepare(`SELECT id FROM teams WHERE id = ? AND household_id = ?`).get(targetId, auth.householdId);
    if (!owned) return NextResponse.json({ error: "Team not found" }, { status: 404 });

    if (name !== undefined) {
      await rawDb.prepare(`UPDATE teams SET name = ? WHERE id = ? AND household_id = ?`).run(name, targetId, auth.householdId);
    }

    const updated = await rawDb.prepare(`SELECT * FROM teams WHERE id = ?`).get(targetId) as any;
    return NextResponse.json(updated);
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Teams PUT failed");
    return NextResponse.json({ error: "Failed to update team" }, { status: 500 });
  }
}

async function DELETE(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const body = await request.json();
    const { id } = body;
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const owned = await rawDb.prepare(`SELECT id FROM teams WHERE id = ? AND household_id = ?`).get(id, auth.householdId);
    if (!owned) return NextResponse.json({ error: "Team not found" }, { status: 404 });

    await rawDb.prepare(`DELETE FROM team_members WHERE team_id = ?`).run(id);
    await rawDb.prepare(`DELETE FROM teams WHERE id = ? AND household_id = ?`).run(id, auth.householdId);
    return NextResponse.json({ success: true });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Teams DELETE failed");
    return NextResponse.json({ error: "Failed to delete team" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/teams", withTenant(GET));
export { GET_impl as GET };
const POST_impl = withRoute("POST /api/teams", withTenant(POST));
export { POST_impl as POST };
const PUT_impl = withRoute("PUT /api/teams", withTenant(PUT));
export { PUT_impl as PUT };
const DELETE_impl = withRoute("DELETE /api/teams", withTenant(DELETE));
export { DELETE_impl as DELETE };
