import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { currentRequestId } from "@/db/tenant";
import { error } from "@/lib/logger.server";
import { isRestrictedSession, verifyAuth } from "@/lib/auth";
import { seesHouseholdBoard } from "@/lib/boardScope";
import { getHouseholdBoardSettings } from "@/lib/db/service";
import { takeoverExpiresAt } from "@/lib/review";

/**
 * Ask to take over a named owner's `todo`/`doing` work (O9, §7).
 *
 * A takeover is a **proposal**: `assigned_to` does not move here (O5). The row
 * this creates is decided by `PUT /api/reviews/[reviewId]`, and the move itself
 * lives inside `applyReview`'s compare-and-set so a reassignment between request
 * and decision cannot be silently overwritten.
 *
 * Validations run in the order §11 lists them: the read gate first (you cannot
 * ask for work you cannot see), then pool/own/status, then the one-pending guard.
 * The partial unique index `idx_reviews_pending_kind` is the real guard against
 * two simultaneous requests; the pre-check only gives the friendly message.
 */
async function POST(request: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  try {
    const { jobId } = await params;

    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const job = (await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId)) as any;
    if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    const jobList = (await rawDb
      .prepare(`SELECT household_id FROM lists WHERE id = ?`)
      .get(job.list_id)) as any;
    if (!jobList || jobList.household_id !== auth.householdId) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    // The same gate as `GET /api/jobs/[jobId]`: a restricted session may only ask
    // for work its board shows it. Failure is a 404, not a 403, so the endpoint
    // does not reveal that the job exists.
    const settings = await getHouseholdBoardSettings(auth.householdId);
    const mayRead =
      !isRestrictedSession(auth) ||
      seesHouseholdBoard(auth, settings.restrictedBoardScope) ||
      !job.assigned_to ||
      job.assigned_to === auth.userId;
    if (!mayRead) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    // O9: a pool job is claimed instantly; asking to take it from "nobody" makes
    // no sense and would bypass the one-step claim.
    if (!job.assigned_to) {
      return NextResponse.json({ error: "This chore is unassigned — claim it instead." }, { status: 409 });
    }
    if (job.assigned_to === auth.userId) {
      return NextResponse.json({ error: "This chore is already yours." }, { status: 400 });
    }
    if (job.status !== "todo" && job.status !== "doing") {
      return NextResponse.json(
        { error: `A ${job.status} chore cannot be taken over.` },
        { status: 409 },
      );
    }

    const existing = await rawDb
      .prepare(
        `SELECT 1 FROM reviews WHERE job_id = ? AND kind = 'takeover' AND status = 'pending'`,
      )
      .get(jobId);
    if (existing) {
      return NextResponse.json(
        { error: "There is already a pending takeover request for this chore." },
        { status: 409 },
      );
    }

    const now = new Date().toISOString();
    // `ON CONFLICT DO NOTHING` is the race guard: two simultaneous requests both
    // pass the pre-check, and only the one whose INSERT commits returns a row.
    const created = (await rawDb
      .prepare(
        `INSERT INTO reviews (id, household_id, job_id, kind, requested_by, from_assignee, to_assignee, status, expires_at, created_at, updated_at, request_id)
         VALUES (?, ?, ?, 'takeover', ?, ?, ?, 'pending', ?, ?, ?, ?)
         ON CONFLICT DO NOTHING
         RETURNING *`,
      )
      .get(
        `rev-${crypto.randomUUID()}`,
        jobList.household_id,
        jobId,
        auth.userId,
        job.assigned_to,
        auth.userId,
        takeoverExpiresAt(now),
        now,
        now,
        currentRequestId(),
      )) as any;
    if (!created) {
      return NextResponse.json(
        { error: "There is already a pending takeover request for this chore." },
        { status: 409 },
      );
    }

    return NextResponse.json(created);
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Job takeover POST failed");
    return NextResponse.json({ error: "Failed to request takeover" }, { status: 500 });
  }
}

const POST_impl = withRoute("POST /api/jobs/[jobId]/takeover", withTenant(POST));
export { POST_impl as POST };
