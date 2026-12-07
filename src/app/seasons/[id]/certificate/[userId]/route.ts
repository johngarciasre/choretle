/**
 * `/seasons/[id]/certificate/[userId]` — the printable certificate
 * (seasons & awards plan S10, S11).
 *
 * Historical by construction: only a closed `award_periods` row renders, and
 * the content comes from the frozen `award_results` snapshot. The member's
 * current running balance is optional: a membership removed after the season
 * closed still gets a certificate, just without the balance line. A later
 * ledger correction never rewrites it (S5, S11).
 *
 * The gate is the ceremony's gate (`showCompetitive` and `awardsEnabled`), and
 * it runs before the period lookup so a disabled household cannot tell an
 * existing season from a missing one. Off or not found is the same tiny 404.
 */
import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { suspendTenant } from "@/db/tenant";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { verifyAuth } from "@/lib/auth";
import { getHouseholdPointsSettings } from "@/lib/points/settings";
import { pointsVisibility } from "@/lib/points/visibility";
import { renderCertificateHtml } from "@/lib/awards/certificate";

const HTML_HEADERS = { "content-type": "text/html; charset=utf-8" };

function notFound(): Response {
  return new NextResponse(
    "<!doctype html><html><head><meta charset=\"utf-8\" /><title>Not found</title></head><body><p>Not found</p></body></html>",
    { status: 404, headers: HTML_HEADERS },
  );
}

async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; userId: string }> },
) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const db = getDb();
    if (!db) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const householdId = auth.householdId;
    if (!householdId) {
      return NextResponse.json({ error: "Household ID required" }, { status: 400 });
    }

    const settings = await getHouseholdPointsSettings(householdId, db);
    const { showCompetitive } = pointsVisibility(settings);
    if (!showCompetitive || !settings.awardsEnabled) return notFound();

    const { id: periodId, userId } = await params;

    const period = (await db
      .prepare(
        `SELECT id, season_index, starts_on, ends_on
           FROM award_periods
          WHERE id = ? AND household_id = ? AND closed_at IS NOT NULL`,
      )
      .get(periodId, householdId)) as
      | { id: string; season_index: number | string; starts_on: string; ends_on: string }
      | undefined;
    if (!period) return notFound();

    const results = (await db
      .prepare(
        `SELECT award, net_points, tasks_completed
           FROM award_results
          WHERE period_id = ? AND household_id = ? AND user_id = ?`,
      )
      .all(periodId, householdId, userId)) as {
      award: string;
      net_points: number | string;
      tasks_completed: number | string;
    }[];
    if (results.length === 0) return notFound();

    // The member's name lives on the global `users` row, but the tenant-scoped
    // RLS policy only exposes people who still have a membership. Read it as the
    // owner: the frozen award_results rows above already prove this user belongs
    // to this household's closed period, so a departed member still resolves.
    const user = (await suspendTenant(() =>
      db.prepare(`SELECT name FROM users WHERE id = ?`).get(userId),
    )) as { name: string } | undefined;
    const membership = (await db
      .prepare(
        `SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`,
      )
      .get(userId, householdId)) as { points_total: number | string | null } | undefined;
    const household = (await db
      .prepare(`SELECT name FROM households WHERE id = ?`)
      .get(householdId)) as { name: string } | undefined;

    if (!user || !household) return notFound();

    const data = {
      householdName: household.name,
      memberName: user.name,
      seasonIndex: Number(period.season_index),
      startsOn: period.starts_on,
      endsOn: period.ends_on,
      netPoints: Number(results[0].net_points),
      tasksCompleted: Number(results[0].tasks_completed),
      awards: results.map((row) => row.award),
      runningBalance: membership ? Number(membership.points_total ?? 0) : null,
    };

    return new NextResponse(renderCertificateHtml(data), {
      status: 200,
      headers: { ...HTML_HEADERS, "cache-control": "no-store" },
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Certificate GET failed");
    return NextResponse.json({ error: "Failed to render certificate" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /seasons/[id]/certificate/[userId]", withTenant(GET));
export { GET_impl as GET };
