/**
 * `POST /api/internal/tick` — run the scheduler now.
 *
 * For manually forcing a tick and for a future CronJob, so it authenticates
 * with a shared secret header rather than a session: there is no person here.
 * It calls the same `runTick()` the interval calls; the endpoint is not a second
 * code path.
 *
 * Deliberately **not** wrapped in `withTenant`: the tick is cross-household by
 * definition, and a tenant scope would hide every household but one from the
 * plan.
 */
import { NextRequest, NextResponse } from "next/server";
import { runTick } from "@/lib/tick";
import { error as logError } from "@/lib/logger.server";
import { withRoute } from "@/lib/metrics";

const HEADER = "x-scheduler-token";

/** Constant-time-ish comparison; the secret is never logged or echoed. */
function authorised(request: NextRequest): boolean {
  const expected = process.env.SCHEDULER_TOKEN || "";
  // Fail closed when the server has no token configured: an unauthenticated
  // generation endpoint would let anyone drain a household's day.
  if (!expected) return false;
  const supplied = request.headers.get(HEADER) || "";
  if (supplied.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= supplied.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

async function POST_impl(request: NextRequest) {
  if (!authorised(request)) {
    return NextResponse.json({ error: "Invalid scheduler token" }, { status: 401 });
  }

  try {
    const result = await runTick(new Date());
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    logError({ err: String(err), stack: (err as Error).stack }, "[tick] internal run failed");
    return NextResponse.json({ error: "Tick failed" }, { status: 500 });
  }
}

export const POST = withRoute("POST /api/internal/tick", POST_impl);
