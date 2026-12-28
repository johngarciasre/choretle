import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { canApprove, verifyAuth } from "@/lib/auth";

/** The status values `reviews_status_check` allows (005_reviews.sql). */
const STATUSES = ["pending", "approved", "rejected", "cancelled", "expired"] as const;
/** The kinds `reviews_kind_check` allows. */
const KINDS = ["completion", "takeover"] as const;

function isOneOf<T extends readonly string[]>(values: T, value: string): value is T[number] {
  return (values as readonly string[]).includes(value);
}

/**
 * The review queue: every review in the household, newest first.
 *
 * A review is a proposal about **someone else's** work, so reading the queue is
 * the same authority as deciding a submission (`canApprove` — adult parent or
 * helper). A kid or tablet PIN session gets a 403 rather than a filtered view.
 *
 * The wire shape is flat camelCase, one row per review, because the page renders
 * the two kinds in one list. `requestedByName` is the asker; `reviewerName` is
 * the decider (the old `reviewer_name` labelled the requester as the reviewer).
 */
async function GET(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!canApprove(auth)) {
      return NextResponse.json({ error: "Parent or helper access required" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status");
    const kind = searchParams.get("kind");
    if (status !== null && !isOneOf(STATUSES, status)) {
      return NextResponse.json(
        { error: "status must be one of pending, approved, rejected, cancelled, expired" },
        { status: 400 },
      );
    }
    if (kind !== null && !isOneOf(KINDS, kind)) {
      return NextResponse.json(
        { error: "kind must be completion or takeover" },
        { status: 400 },
      );
    }

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const where = ["r.household_id = ?"];
    const params: any[] = [auth.householdId];
    if (status !== null) {
      where.push("r.status = ?");
      params.push(status);
    }
    if (kind !== null) {
      where.push("r.kind = ?");
      params.push(kind);
    }

    const rows = (await rawDb
      .prepare(
        `SELECT r.id,
                r.job_id,
                j.name AS job_name,
                j.points AS job_points,
                j.status AS job_status,
                j.assigned_to AS job_assigned_to,
                r.kind,
                r.status,
                r.notes,
                r.requested_by,
                requester.name AS requested_by_name,
                r.reviewer_id,
                decider.name AS reviewer_name,
                r.from_assignee,
                from_u.name AS from_assignee_name,
                r.to_assignee,
                to_u.name AS to_assignee_name,
                r.decision_source,
                r.decided_at,
                r.created_at,
                r.updated_at,
                r.expires_at
           FROM reviews r
           LEFT JOIN jobs j ON j.id = r.job_id
           LEFT JOIN users requester ON requester.id = r.requested_by
           LEFT JOIN users decider ON decider.id = r.reviewer_id
           LEFT JOIN users from_u ON from_u.id = r.from_assignee
           LEFT JOIN users to_u ON to_u.id = r.to_assignee
          WHERE ${where.join(" AND ")}
          ORDER BY r.created_at DESC`,
      )
      .all(...params)) as any[];

    return NextResponse.json(
      rows.map((row) => ({
        id: row.id,
        jobId: row.job_id,
        jobName: row.job_name,
        jobPoints: row.job_points ?? null,
        jobStatus: row.job_status,
        jobAssignedTo: row.job_assigned_to,
        kind: row.kind,
        status: row.status,
        notes: row.notes,
        requestedBy: row.requested_by,
        requestedByName: row.requested_by_name,
        reviewerId: row.reviewer_id,
        reviewerName: row.reviewer_name,
        fromAssignee: row.from_assignee,
        fromAssigneeName: row.from_assignee_name ?? null,
        toAssignee: row.to_assignee,
        toAssigneeName: row.to_assignee_name ?? null,
        decisionSource: row.decision_source,
        decidedAt: row.decided_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        expiresAt: row.expires_at,
      })),
    );
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Get reviews failed");
    return NextResponse.json({ error: "Failed to fetch reviews" }, { status: 500 });
  }
}

// A review is created by submitting work (`PUT /api/jobs/[jobId]`) or asking
// for a takeover (`POST /api/jobs/[jobId]/takeover`), never by hand: the old
// POST let any adult name anyone as reviewer. There is no POST here on purpose,
// and the review queue page only reads (GET).

const GET_impl = withRoute("GET /api/reviews", withTenant(GET));
export { GET_impl as GET };
