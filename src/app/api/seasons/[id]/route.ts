/**
 * `/api/seasons/[id]` — one closed season's ceremony data (plan S8, S10).
 * Same visibility gate as `/api/seasons`; a period that is open, unknown or
 * another household's is a 404.
 */
import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { verifyAuth } from "@/lib/auth";
import { error } from "@/lib/logger.server";
import { getHouseholdPointsSettings } from "@/lib/points/settings";
import { pointsVisibility } from "@/lib/points/visibility";
import { getCeremony } from "@/lib/awards/standings";

async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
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

    const periodId = (await params).id;
    const ceremony = await getCeremony(householdId, periodId);
    if (!ceremony) {
      return NextResponse.json({ error: "Season not found" }, { status: 404 });
    }

    return NextResponse.json({ enabled: true, ...ceremony });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Season ceremony GET failed");
    return NextResponse.json({ error: "Failed to fetch season" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/seasons/[id]", withTenant(GET));
export { GET_impl as GET };
