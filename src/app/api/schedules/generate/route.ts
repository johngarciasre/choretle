import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { autoGenerateJobs } from "@/lib/slateAutoGen";
import { getHouseholdTimezone } from "@/lib/db/service";
import { localDateOf } from "@/lib/schedule";
import { error } from "@/lib/logger.server";
import { verifyAuth, canAuthor } from "@/lib/auth";

async function POST(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const requested = typeof body?.date === "string" ? body.date.trim() : "";

    // A day key is a day key. Anything else is an instant, which the household's
    // own timezone turns into the day it falls on.
    let localDate: string | undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(requested)) {
      localDate = requested;
    } else if (requested) {
      const instant = new Date(requested);
      if (isNaN(instant.getTime())) {
        return NextResponse.json({ error: "Invalid date" }, { status: 400 });
      }
      localDate = localDateOf(instant, await getHouseholdTimezone(auth.householdId));
    }

    // The household always comes from the session — never from the request body.
    const jobs = await autoGenerateJobs(auth.householdId, localDate);

    return NextResponse.json({ jobs, count: jobs.length });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Auto-generation failed");
    return NextResponse.json(
      { error: "Failed to generate jobs" },
      { status: 500 },
    );
  }
}

const POST_impl = withRoute("POST /api/schedules/generate", withTenant(POST));
export { POST_impl as POST };
