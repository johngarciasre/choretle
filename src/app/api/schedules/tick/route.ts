/**
 * `POST /api/schedules/tick` — "Generate now" for the caller's household.
 *
 * Leader-facing and scoped to the caller's own household, which is the whole
 * difference between this and `/api/internal/tick`. It runs the same
 * `runHouseholdDay()` the scheduler runs per unit — generation, one missed
 * occurrence per slate, retirement — so the button can never disagree with the
 * timer.
 *
 * Authority is asked through `canAuthor()` (D26): the button exists for whoever
 * may configure the household's chores, and a PIN session never qualifies even
 * for a leader's account.
 */
import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, canAuthor } from "@/lib/auth";
import { getHouseholdTimezone } from "@/lib/db/service";
import { todayIn } from "@/lib/schedule";
import { runHouseholdDay } from "@/lib/tick";
import { error as logError } from "@/lib/logger.server";

async function POST(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }
    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Leader access required" }, { status: 403 });
    }

    // The household comes from the session and the day from its own timezone —
    // never from the request body.
    const localDate = todayIn(await getHouseholdTimezone(auth.householdId));
    const result = await runHouseholdDay(auth.householdId, localDate);

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    logError({ err: String(err), stack: (err as Error).stack }, "Manual tick failed");
    return NextResponse.json({ error: "Failed to run the tick" }, { status: 500 });
  }
}

const POST_impl = withRoute("POST /api/schedules/tick", withTenant(POST));
export { POST_impl as POST };
