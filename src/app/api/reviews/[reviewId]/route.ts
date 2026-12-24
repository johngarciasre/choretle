import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { canApprove, canAuthor, verifyAuth, type AuthResult } from "@/lib/auth";
import { applyReview, type ReviewSource } from "@/lib/review";

/** The only decisions this endpoint records; everything else is a 400. */
const DECISIONS = ["approved", "rejected", "cancelled"] as const;
type Decision = (typeof DECISIONS)[number];

function isDecision(value: unknown): value is Decision {
  return typeof value === "string" && (DECISIONS as readonly string[]).includes(value);
}

/**
 * Cancelling is not a judgement: the requester may withdraw their own pending
 * item (O8), and a leader may clear a stuck row. Returns the source to record,
 * or null when the session is entitled to neither.
 */
function cancelSource(review: any, auth: AuthResult): ReviewSource | null {
  if (review.requested_by && review.requested_by === auth.userId) return "requester";
  if (canAuthor(auth)) return "leader";
  return null;
}

async function GET(request: NextRequest, { params }: { params: Promise<{ reviewId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });
    const reviewId = (await params).reviewId;
    const result = await rawDb.prepare(
      `SELECT r.*, j.name as job_name, u.name as reviewer_name FROM reviews r LEFT JOIN jobs j ON r.job_id = j.id LEFT JOIN users u ON r.reviewer_id = u.id WHERE r.id = ? AND r.household_id = ?`
    ).get(reviewId, auth.householdId) as any;
    if (!result) return NextResponse.json({ error: "Review not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Get review failed");
    return NextResponse.json({ error: "Failed to fetch review" }, { status: 500 });
  }
}

async function PUT(request: NextRequest, { params }: { params: Promise<{ reviewId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });
    const reviewId = (await params).reviewId;

    // A review is only reachable from its own household. Absent and
    // cross-household are the same 404 on purpose.
    const review = await rawDb.prepare(
      `SELECT * FROM reviews WHERE id = ? AND household_id = ?`
    ).get(reviewId, auth.householdId) as any;
    if (!review) return NextResponse.json({ error: "Review not found" }, { status: 404 });

    const job = await rawDb.prepare(
      `SELECT id, status, assigned_to FROM jobs WHERE id = ?`
    ).get(review.job_id) as any;
    if (!job) return NextResponse.json({ error: "Review not found" }, { status: 404 });

    const body = await request.json();
    const { status, notes } = body;
    if (!isDecision(status)) {
      return NextResponse.json(
        { error: "status must be approved, rejected or cancelled" },
        { status: 400 },
      );
    }

    // The **kind decides the rules**, not the completion self-approval check
    // first: a takeover approval needs a different authority, and P3's owner
    // release must not be 403'd by the completion rule. Cancelling stays the
    // same for both kinds — the requester withdraws (O8), a leader clears a
    // stuck row (resolved 1 Dec 2026).
    let source: ReviewSource;
    if (status === "cancelled") {
      const resolved = cancelSource(review, auth);
      if (!resolved) {
        return NextResponse.json({ error: "Not allowed to cancel this review" }, { status: 403 });
      }
      source = resolved;
    } else if (review.kind === "completion") {
      // Approving is parent/helper work, and never from a PIN session.
      if (!canApprove(auth)) {
        return NextResponse.json({ error: "Parent or helper access required" }, { status: 403 });
      }
      // "I did it and I approve it" is refused even for a leader (§6). A legacy
      // unassigned submission has no `assigned_to`, so its pending asker is the
      // worker whose own approval would pay them.
      if (
        auth.userId === job.assigned_to ||
        (!job.assigned_to && auth.userId === review.requested_by)
      ) {
        return NextResponse.json({ error: "You cannot approve your own work" }, { status: 403 });
      }
      // A submission review is a proposal about the `under_review` state. The
      // job route can take a job out of review directly (`under_review -> doing`,
      // the job page's "Send Back"), which leaves the row pending, and
      // `completeJob` would happily complete a `todo`/`doing` job. Refuse the
      // stale approval instead of paying work nobody resubmitted. A `done` or
      // `lost` job is allowed through: `completeJob` early-returns or refuses, so
      // a leftover row still resolves without a second payout.
      if (status === "approved" && (job.status === "todo" || job.status === "doing")) {
        return NextResponse.json(
          { error: "This submission is no longer under review" },
          { status: 409 },
        );
      }
      source = "leader";
    } else if (review.kind === "takeover") {
      // Moving work between people is authoring (O3): rejecting is `canAuthor`
      // only. Approving has a second, narrower route — **owner release** (O4):
      // the current assignee consents to their own work moving. Consent is not
      // judgement, so it never consults `canApprove`, and a PIN-session owner
      // can release. Ownership is checked first, so a leader who also owns the
      // job records `owner`, not `leader`.
      //
      // `job.assigned_to` must be non-null and equal the actor: a pool job's
      // NULL owner must not match. Owner reject is deliberately absent (O4/§15)
      // — the owner's only lever is release; a leader decides a rejection.
      if (status === "approved" && job.assigned_to && job.assigned_to === auth.userId) {
        source = "owner";
      } else if (canAuthor(auth)) {
        source = "leader";
      } else {
        return NextResponse.json({ error: "Only the current owner or a leader can decide this request." }, { status: 403 });
      }
    } else {
      return NextResponse.json({ error: "Unknown review kind" }, { status: 400 });
    }

    // One writer (O2): the decision, its effect and its history row are all
    // `applyReview`'s job. A row somebody else already decided is a 409.
    const result = await applyReview(reviewId, status, {
      actorId: auth.userId,
      source,
      reason: typeof notes === "string" && notes.trim() ? notes : undefined,
      viaReviewEndpoint: review.kind === "completion",
    });
    if (!result.applied) {
      return NextResponse.json({ error: "This review has already been decided" }, { status: 409 });
    }
    return NextResponse.json(result.review);
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Update review failed");
    return NextResponse.json({ error: "Failed to update review" }, { status: 500 });
  }
}

async function DELETE(request: NextRequest, { params }: { params: Promise<{ reviewId: string }> }) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });
    const reviewId = (await params).reviewId;

    const review = await rawDb.prepare(
      `SELECT * FROM reviews WHERE id = ? AND household_id = ?`
    ).get(reviewId, auth.householdId) as any;
    if (!review) return NextResponse.json({ error: "Review not found" }, { status: 404 });

    // Withdrawal is a transition, never a delete (§6): the row keeps the record
    // of who asked and that they took it back.
    const source = cancelSource(review, auth);
    if (!source) {
      return NextResponse.json({ error: "Not allowed to cancel this review" }, { status: 403 });
    }

    const result = await applyReview(reviewId, "cancelled", { actorId: auth.userId, source });
    if (!result.applied) {
      return NextResponse.json({ error: "This review has already been decided" }, { status: 409 });
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Delete review failed");
    return NextResponse.json({ error: "Failed to cancel review" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/reviews/[reviewId]", withTenant(GET));
export { GET_impl as GET };
const PUT_impl = withRoute("PUT /api/reviews/[reviewId]", withTenant(PUT));
export { PUT_impl as PUT };
const DELETE_impl = withRoute("DELETE /api/reviews/[reviewId]", withTenant(DELETE));
export { DELETE_impl as DELETE };
