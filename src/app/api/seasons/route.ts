/**
 * `/api/seasons` — the open season's live standings and the closed history
 * (seasons & awards plan S3, S8, S10). Gated exactly like `/api/medals`:
 * competitive surfaces need points and the leaderboard, plus awards on.
 */
import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { verifyAuth } from "@/lib/auth";
import { error } from "@/lib/logger.server";
import { getHouseholdTimezone } from "@/lib/db/service";
import { getHouseholdPointsSettings } from "@/lib/points/settings";
import { pointsVisibility } from "@/lib/points/visibility";
import { getLiveStandings, getSeasonHistory } from "@/lib/awards/standings";

async function GET(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const householdId = auth.householdId;
    if (!householdId) {
      return NextResponse.json({ error: "Household ID required" }, { status: 400 });
    }

    const settings = await getHouseholdPointsSettings(householdId);
    const { showCompetitive } = pointsVisibility(settings);
    if (!showCompetitive || !settings.awardsEnabled) {
      return NextResponse.json({ enabled: false });
    }

    const tz = await getHouseholdTimezone(householdId);
    const current = await getLiveStandings(householdId, tz);
    const past = await getSeasonHistory(householdId);

    return NextResponse.json({ enabled: true, current, past });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Seasons GET failed");
    return NextResponse.json({ error: "Failed to fetch seasons" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/seasons", withTenant(GET));
export { GET_impl as GET };
