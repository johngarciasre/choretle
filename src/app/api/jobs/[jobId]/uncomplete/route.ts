import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { canAuthor, verifyAuth } from "@/lib/auth";
import { uncompleteJob } from "@/lib/jobUncompletion";
import { serializeJob } from "@/lib/jobSerialize";

/**
 * Leader-only un-completion (points-economy plan §6).
 *
 * Moves a `done` job back to `doing` in its next cycle and reverses the prior
 * cycle's awards. The reason is required; `waivePenalty` skips only the two
 * penalty rows, never the reversals. The single writer owns the transaction and
 * the transition race guard, so a replay is a 409 with no side effects.
 */
async function POST(request: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    const { jobId } = await params;
    const body = await request.json().catch(() => ({}));

    const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
    if (!reason) {
      return NextResponse.json({ error: "A reason is required" }, { status: 400 });
    }
    const waivePenalty = body?.waivePenalty === true;

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const job = (await rawDb
      .prepare(
        `SELECT j.id, l.household_id
           FROM jobs j
           JOIN lists l ON l.id = j.list_id
          WHERE j.id = ?`,
      )
      .get(jobId)) as any;
    if (!job || job.household_id !== auth.householdId) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const result = await uncompleteJob(jobId, {
      actorId: auth.userId,
      reason,
      waivePenalty,
    });

    if (result.outcome === "not_found") {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    if (result.outcome === "not_done") {
      return NextResponse.json(
        { error: "Only a completed chore can be un-completed." },
        { status: 409 },
      );
    }

    // Same camelCase contract the job GET/PUT answer with, including the new
    // cycle, so the page can replace its whole `job` without a reload.
    return NextResponse.json({ success: true, job: serializeJob(result.job) });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Job un-completion failed");
    return NextResponse.json({ error: "Failed to un-complete job" }, { status: 500 });
  }
}

const POST_impl = withRoute("POST /api/jobs/[jobId]/uncomplete", withTenant(POST));
export { POST_impl as POST };
