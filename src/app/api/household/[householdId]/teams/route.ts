import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { verifyAuth, canAuthor } from "@/lib/auth";

async function GET(request: NextRequest, { params }: { params: Promise<{ householdId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const householdId = (await params).householdId;
    if (householdId !== auth.householdId) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const teams = await rawDb.prepare(`SELECT * FROM teams WHERE household_id = ?`).all(householdId) as any[];
    const teamsWithMembers: any[] = [];
    if (teams && teams.length > 0) {
      for (const team of teams) {
        const members = await rawDb.prepare(
          `SELECT tm.*, u.name as user_name, u.avatar_url FROM team_members tm LEFT JOIN users u ON tm.user_id = u.id WHERE tm.team_id = ?`
        ).all(team.id) as any[];
        teamsWithMembers.push({ ...team, members: (members || []).map((m: any) => ({
          id: m.id, userId: m.user_id, userName: m.user_name, avatarUrl: m.avatar_url,
        })) });
      }
    }
    return NextResponse.json(teamsWithMembers);
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Household teams GET failed");
    return NextResponse.json({ error: "Failed to fetch teams" }, { status: 500 });
  }
}

async function POST(request: NextRequest, { params }: { params: Promise<{ householdId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const body = await request.json();
    const { name } = body;
    const householdId = (await params).householdId;
    if (householdId !== auth.householdId) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const now = new Date().toISOString();
    const teamId = `team-${crypto.randomUUID()}`;
    await rawDb.prepare(`INSERT INTO teams (id, household_id, name, logo_url, created_at) VALUES (?, ?, ?, NULL, ?)`).run(teamId, householdId, name, now);

    const result = await rawDb.prepare(`SELECT * FROM teams WHERE id = ?`).get(teamId) as any;
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Household teams POST failed");
    return NextResponse.json({ error: "Failed to create team" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/household/[householdId]/teams", withTenant(GET));
export { GET_impl as GET };
const POST_impl = withRoute("POST /api/household/[householdId]/teams", withTenant(POST));
export { POST_impl as POST };
