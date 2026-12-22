import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { currentRequestId } from "@/db/tenant";
import { error } from "@/lib/logger.server";
import { type AuthResult, canApprove, canAuthor, isRestrictedSession, verifyAuth } from "@/lib/auth";
import { seesHouseholdBoard } from "@/lib/boardScope";
import { getHouseholdBoardSettings } from "@/lib/db/service";
import { canTransition } from "@/lib/jobStatus";
import { completeJob } from "@/lib/jobCompletion";
import { reassignJob, type ReassignUpdate } from "@/lib/jobAssignment";
import { applyReview, cancelPendingTakeoversForJob } from "@/lib/review";
import { priceForUser } from "@/lib/points/pricing";
import { resolveJobPoints } from "@/lib/points/score";
import { normalizePointValue } from "@/lib/points/input";
import { serializeJob } from "@/lib/jobSerialize";

async function verifyLocalAuth(request: NextRequest): Promise<AuthResult | { error: string }> {
  const auth = await verifyAuth(request);
  if (!auth) return { error: "No token provided" };
  const rawDb = getDb();
  if (!rawDb) return { error: "Database not initialized" };
  try {
    return {
      userId: auth.userId,
      householdId: auth.householdId,
      membershipId: auth.membershipId,
      role: auth.role,
      kind: auth.kind,
      sessionId: auth.sessionId,
    };
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Token verification failed");
    return { error: "Invalid token" };
  }
}

/**
 * Pending proposals on a job, in the shape the job page reads (P3).
 *
 * Read inside the caller's visibility gate — GET puts it after the
 * restricted-session check, and PUT only answers for a caller already allowed to
 * write the job, so this adds no reach. One row per kind at most (the partial
 * unique index), oldest first for a stable order.
 */
async function loadPendingReviews(rawDb: any, jobId: string) {
  const rows = await rawDb.prepare(
    `SELECT r.id, r.kind, r.requested_by, r.from_assignee, r.to_assignee, r.expires_at, r.status,
            ru.name as requester_name
       FROM reviews r
       LEFT JOIN users ru ON r.requested_by = ru.id
      WHERE r.job_id = ? AND r.status = 'pending'
      ORDER BY r.created_at ASC, r.id ASC`
  ).all(jobId) as any[];
  return (rows || []).map((r: any) => ({
    id: r.id,
    kind: r.kind,
    requestedBy: r.requested_by,
    requestedByName: r.requester_name ?? null,
    fromAssignee: r.from_assignee,
    toAssignee: r.to_assignee,
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    status: r.status,
  }));
}

async function GET(request: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  try {
    const parsedParams = await params;
    const jobId = parsedParams.jobId;
    const authResult = await verifyLocalAuth(request);
    if ("error" in authResult) return NextResponse.json({ error: authResult.error }, { status: 401 });
    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const job = await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
    if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    const jobList = await rawDb.prepare(`SELECT household_id FROM lists WHERE id = ?`).get(job.list_id) as any;
    if (!jobList || jobList.household_id !== authResult.householdId)
      return NextResponse.json({ error: "Job not found" }, { status: 404 });

    // A restricted session reads its own chores, and — when the household shares
    // its board (D13) — any chore that board is showing. Without the wide half,
    // every card on a shared board was a dead link: the list rendered it and this
    // route 404'd.
    const settings = await getHouseholdBoardSettings(authResult.householdId);
    const mayRead =
      !isRestrictedSession(authResult) ||
      seesHouseholdBoard(authResult, settings.restrictedBoardScope) ||
      !job.assigned_to ||
      job.assigned_to === authResult.userId;
    if (!mayRead) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const task = await rawDb.prepare(
      `SELECT t.* FROM slate_tasks st
       JOIN tasks t ON t.id = st.task_id
       JOIN slates s ON s.id = st.slate_id
       WHERE st.id = ? AND s.household_id = ?`
    ).get(job.slate_task_id, authResult.householdId) as any;

    const commentsRaw = await rawDb.prepare(
      `SELECT c.*, u.name as user_name, u.avatar_url FROM comments c LEFT JOIN users u ON c.user_id = u.id WHERE c.job_id = ? ORDER BY c.created_at DESC`
    ).all(jobId) as any[];

    const historyRaw = await rawDb.prepare(
      `SELECT jh.*, u.name as user_name, u.avatar_url FROM job_history jh LEFT JOIN users u ON jh.user_id = u.id WHERE jh.job_id = ? ORDER BY jh.created_at DESC`
    ).all(jobId) as any[];

    // Pending proposals on this job, read *inside* the visibility gate above so
    // the job page learns nothing a caller could not already see.
    const pendingReviews = await loadPendingReviews(rawDb, jobId);

    // The job's own ledger rows are part of its breakdown, and are read only
    // after the household and visibility gates above — never for a caller who
    // could not see the job itself.
    const ledgerRaw = await rawDb.prepare(
      `SELECT id, kind, points, cycle, user_id, review_id, source, note, created_at
         FROM points_ledger
        WHERE job_id = ?
        ORDER BY created_at, id`,
    ).all(jobId) as any[];
    const ledger = (ledgerRaw || []).map((row: any) => ({
      id: row.id,
      kind: row.kind,
      points: row.points,
      cycle: row.cycle,
      userId: row.user_id ?? null,
      reviewId: row.review_id ?? null,
      source: row.source ?? null,
      note: row.note ?? null,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    }));

    return NextResponse.json({
      ...serializeJob(job),
      task: task ? { id: task.id, name: task.name, description: task.description, points: task.points } : null,
      comments: (commentsRaw || []).map((c: any) => ({
        id: c.id, content: c.content, userId: c.user_id, userName: c.user_name,
        avatarUrl: c.avatar_url, createdAt: c.created_at ? new Date(c.created_at).toISOString() : new Date().toISOString(),
      })),
      jobHistory: (historyRaw || []).map((h: any) => ({
        id: h.id, action: h.action, details: h.details, userId: h.user_id,
        userName: h.user_name, avatarUrl: h.avatar_url,
        createdAt: h.created_at ? new Date(h.created_at).toISOString() : new Date().toISOString(),
      })),
      pendingReviews,
      ledger,
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Job GET failed");
    return NextResponse.json({ error: "Failed to fetch job" }, { status: 500 });
  }
}

async function PUT(request: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  try {
    const parsedParams = await params;
    const jobId = parsedParams.jobId;
    const authResult = await verifyLocalAuth(request);
    if ("error" in authResult) return NextResponse.json({ error: authResult.error }, { status: 401 });
    const body = await request.json();
    const { status, assignedTo, claim } = body;
    if (!claim && !status) return NextResponse.json({ error: "Status is required" }, { status: 400 });
    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const job = await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
    if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    const jobList = await rawDb.prepare(`SELECT household_id FROM lists WHERE id = ?`).get(job.list_id) as any;
    if (!jobList || jobList.household_id !== authResult.householdId)
      return NextResponse.json({ error: "Access denied" }, { status: 403 });

    // Writes stay personal even on a shared board: reading someone else's chore
    // is the point of D13's `'household'`, finishing it for them is not.
    if (isRestrictedSession(authResult) && job.assigned_to && job.assigned_to !== authResult.userId) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    // A reassignment target must be a member of the same household.
    if (assignedTo && !await rawDb.prepare(`SELECT user_id FROM memberships WHERE user_id = ? AND household_id = ?`).get(assignedTo, authResult.householdId))
      return NextResponse.json({ error: "Assignee not found" }, { status: 404 });

    // Moving a chore between people is parent work.
    if (assignedTo && assignedTo !== job.assigned_to && !canAuthor(authResult)) {
      return NextResponse.json({ error: "Only a parent can reassign a chore" }, { status: 403 });
    }

    const now = new Date().toISOString();

    // The job page replaces its whole `job` with this response. Return the same
    // view state a `GET` would, or the pending-takeover block and the owner's
    // Release button disappear after any status click until the next reload
    // (P3/O4: the release path has to survive the page's own buttons).
    const jobPayload = async (row: any) => ({
      ...serializeJob(row),
      pendingReviews: await loadPendingReviews(rawDb, jobId),
    });

    // Grabbing an unassigned chore: the WHERE clause keeps the check and the
    // write in one step, so two kids racing for it cannot both win.
    if (claim) {
      const price = await priceForUser(rawDb, authResult.householdId, job, authResult.userId);
      const claimed = await rawDb.prepare(
        `UPDATE jobs
            SET assigned_to = ?, assigned_by = ?,
                points_adjustment = ?, points_bonus_pct = ?,
                points = ?, updated_at = ?
          WHERE id = ? AND assigned_to IS NULL AND status = 'todo'`
      ).run(
        authResult.userId,
        authResult.userId,
        price.adjustment,
        price.boostPct,
        price.points,
        now,
        jobId,
      );
      if (claimed.changes === 0) {
        return NextResponse.json({ error: "This chore has already been grabbed." }, { status: 409 });
      }
      await rawDb.prepare(
        `INSERT INTO job_history (id, job_id, action, details, user_id, created_at, request_id) VALUES (?, ?, 'claimed', ?, ?, ?, ?)`
      ).run(`jh-${crypto.randomUUID()}`, jobId, "Grabbed from the open pool", authResult.userId, now, currentRequestId());
      const grabbed = await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
      return NextResponse.json({ success: true, job: await jobPayload(grabbed) });
    }

    // `done` and `lost` are closed: their owner and their price are history, not
    // an editor's to move. Refuse both here, before the transition table turns a
    // reassignment of closed work into a plausible-looking 400.
    const changesAssignee = Boolean(assignedTo && assignedTo !== job.assigned_to);
    const includesPoints = body.points !== undefined;
    if ((job.status === "done" || job.status === "lost") && (changesAssignee || includesPoints)) {
      return NextResponse.json(
        { error: "Closed chores cannot be reassigned or re-priced." },
        { status: 409 },
      );
    }

    if (!canTransition(job.status, status)) {
      return NextResponse.json(
        { error: `Invalid status change from "${job.status}" to "${status}"` },
        { status: 400 },
      );
    }

    // F1: a pool job may be `doing` unclaimed, but it must never reach
    // `under_review` or `done` with nobody owning the work. A leader names the
    // assignee (or gets a 409 for F4's picker); a non-leader taking the work is
    // claimed to themselves, re-priced, and then proceeds. An already-assigned
    // job keeps the existing rules.
    if (!job.assigned_to && (status === "under_review" || status === "done")) {
      if (status === "under_review" && !assignedTo) {
        if (canAuthor(authResult)) {
          return NextResponse.json(
            { error: "Choose an assignee before submitting or completing this pool chore." },
            { status: 409 },
          );
        }
        const price = await priceForUser(rawDb, authResult.householdId, job, authResult.userId);
        const claimed = await rawDb.prepare(
          `UPDATE jobs
              SET assigned_to = ?, assigned_by = ?,
                  points_adjustment = ?, points_bonus_pct = ?,
                  points = ?, updated_at = ?
            WHERE id = ? AND assigned_to IS NULL AND status = ?`,
        ).run(
          authResult.userId,
          authResult.userId,
          price.adjustment,
          price.boostPct,
          price.points,
          now,
          jobId,
          job.status,
        );
        if (claimed.changes === 0) {
          return NextResponse.json(
            { error: "This chore changed while you were editing; refresh and try again." },
            { status: 409 },
          );
        }
        job.assigned_to = authResult.userId;
        job.assigned_by = authResult.userId;
        job.points_adjustment = price.adjustment;
        job.points_bonus_pct = price.boostPct;
        job.points = price.points;
      } else if (status === "done" && !assignedTo && canAuthor(authResult)) {
        return NextResponse.json(
          { error: "Choose an assignee before submitting or completing this pool chore." },
          { status: 409 },
        );
      }
    }

    // Chores that need verification can only be closed by a parent.
    const isReviewer = canApprove(authResult);
    if (status === "done" && job.verify_required && !isReviewer) {
      return NextResponse.json(
        { error: "This chore needs a parent to approve it before it can be marked done." },
        { status: 403 },
      );
    }

    // Moving the chore to another person before it is closed: the assignee is
    // written first so points go to whoever actually gets credit. The write
    // re-asserts the status read above, so a completion or retirement that
    // landed in between cannot have its closed row rewritten after payout.
    if (assignedTo && assignedTo !== job.assigned_to) {
      let reassignUpdate: ReassignUpdate = { assignedBy: authResult.userId };
      // A `todo` row re-prices, and so does a first assignment: an unassigned
      // `doing`/`under_review` job has no snapshot for a person yet. Once a job
      // is assigned, `doing`/`under_review` move owner and assigner but keep
      // their price locked (§2.1).
      if (job.status === "todo" || !job.assigned_to) {
        const override = normalizePointValue(body.points);
        const pointsBase = override !== null
          ? Math.max(0, override)
          : job.points_base ?? 0;
        const price = await priceForUser(rawDb, authResult.householdId, job, assignedTo);
        reassignUpdate = {
          assignedBy: authResult.userId,
          pointsBase,
          pointsAdjustment: price.adjustment,
          pointsBonusPct: price.boostPct,
          points: resolveJobPoints(pointsBase, price.adjustment, price.boostPct),
        };
      }
      const moved = await reassignJob(rawDb, jobId, assignedTo, job.status, now, reassignUpdate);
      if (!moved) {
        return NextResponse.json(
          { error: "This chore changed while you were editing; refresh and try again." },
          { status: 409 },
        );
      }

      // Every move writes its own audit row (§16.10); direct reassignment used
      // to be the one gap. Name both owners so "who moved this, and from whom?"
      // is answerable without joining ids by hand.
      const owners = (await rawDb
        .prepare(`SELECT id, name FROM users WHERE id IN (?, ?)`)
        .all(job.assigned_to, assignedTo)) as any[];
      const nameOf = (id: string | null) =>
        id ? ((owners.find((row) => row.id === id)?.name as string) ?? id) : "nobody";
      await rawDb.prepare(
        `INSERT INTO job_history (id, job_id, action, details, user_id, created_at, request_id) VALUES (?, ?, 'reassigned', ?, ?, ?, ?)`
      ).run(
        `jh-${crypto.randomUUID()}`,
        jobId,
        `Reassigned from ${nameOf(job.assigned_to)} to ${nameOf(assignedTo)}`,
        authResult.userId,
        now,
        currentRequestId(),
      );

      // O7's counterpart on the direct path: a pending takeover would otherwise
      // later approve against an owner the job no longer has. Only `canAuthor`
      // reaches this branch (above), so the source is always the leader.
      await cancelPendingTakeoversForJob(jobId, {
        actorId: authResult.userId,
        source: "leader",
        reason: "reassigned",
      });
    }

    // A non-author assignee may not direct-complete while their own completion
    // review is pending (resolved 1 Dec 2026, §16.4). Without this, O7 would
    // system-approve and pay them, bypassing the review endpoint's 403. A leader
    // may still direct-complete (§6), and a non-assignee approver may still
    // close the job. An ordinary todo/doing completion has no pending row and is
    // unaffected.
    if (status === "done") {
      const effectiveAssignee = assignedTo && assignedTo !== job.assigned_to ? assignedTo : job.assigned_to;
      const pendingCompletion = await rawDb
        .prepare(`SELECT requested_by FROM reviews WHERE job_id = ? AND kind = 'completion' AND status = 'pending'`)
        .get(jobId) as any;
      const isOwnPendingWork =
        !!pendingCompletion &&
        (effectiveAssignee === authResult.userId ||
          // A legacy unassigned submission has no assignee to compare, so the
          // pending asker is the worker whose own approval would pay them.
          (!job.assigned_to && pendingCompletion.requested_by === authResult.userId));
      if (isOwnPendingWork && !canAuthor(authResult)) {
        return NextResponse.json(
          { error: "You cannot approve your own work; wait for a reviewer." },
          { status: 403 },
        );
      }
    }

    if (status === "done") {
      // One implementation of "this job is done": status, completed_at, history
      // and points awarded exactly once. Shared with the tick.
      const completed = await completeJob(jobId, authResult.userId);
      return NextResponse.json({ success: true, job: await jobPayload(completed.job) });
    }

    // Send Back is a decision, not a bare status change (resolved 1 Dec 2026).
    // `under_review -> doing` from the job page rejects the pending completion
    // proposal through the one writer, so it writes `review_rejected` once and
    // leaves no pending row behind. `applyReview` moves the status itself; the
    // generic UPDATE/history block below is skipped for that transition.
    if (status === "doing" && job.status === "under_review") {
      const pendingCompletion = (await rawDb
        .prepare(
          `SELECT id, requested_by FROM reviews WHERE job_id = ? AND kind = 'completion' AND status = 'pending'`,
        )
        .get(jobId)) as any;
      if (pendingCompletion) {
        // The schema's vocabulary has no helper value; the requester's own
        // send-back records `requester`, anyone else's `leader`.
        const decision = await applyReview(pendingCompletion.id, "rejected", {
          actorId: authResult.userId,
          source: authResult.userId === pendingCompletion.requested_by ? "requester" : "leader",
          reason: "sent back",
        });
        if (decision.applied) {
          const sentBack = (await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId)) as any;
          return NextResponse.json({ success: true, job: await jobPayload(sentBack) });
        }
        // Raced: somebody decided the row first (approved it, or rejected it
        // from another surface). Fall through: the guarded status UPDATE below
        // fails against the now-changed row and answers 409, so the loser never
        // writes a status it read past the decision.
      }
    }

    const updateFields: string[] = ["status = ?", "updated_at = ?"];
    const updateValues: any[] = [status, now];
    updateValues.push(jobId, job.status);
    // Re-assert the status this handler read at the top. Between that read and
    // this write another request may have completed the job — a Send Back racing
    // an approval, for instance. The guard is what keeps a `done` job (already
    // paid, and terminal) from being moved back to `doing` and paid again; the
    // loser gets §11's 409 and a refetch instead.
    const changed = await rawDb
      .prepare(`UPDATE jobs SET ${updateFields.join(", ")} WHERE id = ? AND status = ?`)
      .run(...updateValues);
    if (changed.changes === 0) {
      return NextResponse.json(
        { error: "This chore changed while you were editing; refresh and try again." },
        { status: 409 },
      );
    }

    const updatedJob = await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;

    if (status !== job.status) {
      await rawDb.prepare(
        `INSERT INTO job_history (id, job_id, action, details, user_id, created_at, request_id) VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(`jh-${crypto.randomUUID()}`, jobId, `status_${job.status}_to_${status}`, `Status changed from ${job.status} to ${status}`, authResult.userId, now, currentRequestId());
    }

    // Submitting work puts one completion review in the queue (P1, §6). The
    // transition has already passed `canTransition`, so `under_review` means
    // `doing -> under_review`. `verify_required` is deliberately not consulted:
    // a submission is reviewable whether or not the task demands it.
    //
    // `ON CONFLICT DO NOTHING` keeps the partial unique index
    // (`idx_reviews_pending_kind`) from turning a submit that succeeded above
    // into a 500 — the status UPDATE has no guard of its own.
    if (status === "under_review") {
      await rawDb.prepare(
        `INSERT INTO reviews (id, household_id, job_id, kind, requested_by, status, created_at, updated_at, request_id)
         VALUES (?, ?, ?, 'completion', ?, 'pending', ?, ?, ?)
         ON CONFLICT DO NOTHING`
      ).run(`rev-${crypto.randomUUID()}`, jobList.household_id, jobId, authResult.userId, now, now, currentRequestId());
    }

    return NextResponse.json({
      success: true,
      job: await jobPayload(updatedJob),
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Job PUT failed");
    return NextResponse.json({ error: "Failed to update job status" }, { status: 500 });
  }
}

async function POST(request: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  try {
    const parsedParams = await params;
    const jobId = parsedParams.jobId;
    const authResult = await verifyLocalAuth(request);
    if ("error" in authResult) return NextResponse.json({ error: authResult.error }, { status: 401 });
    const body = await request.json();
    const { content } = body;
    if (!content || typeof content !== "string" || !content.trim())
      return NextResponse.json({ error: "Comment content is required" }, { status: 400 });
    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    const job = await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
    if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    const jobList = await rawDb.prepare(`SELECT household_id FROM lists WHERE id = ?`).get(job.list_id) as any;
    if (!jobList || jobList.household_id !== authResult.householdId)
      return NextResponse.json({ error: "Access denied" }, { status: 403 });

    const now = new Date().toISOString();
    const commentId = `cmt-${crypto.randomUUID()}`;
    await rawDb.prepare(
      `INSERT INTO comments (id, job_id, user_id, content, created_at) VALUES (?, ?, ?, ?, ?)`
    ).run(commentId, jobId, authResult.userId, content.trim(), now);

    const user = await rawDb.prepare(`SELECT name FROM users WHERE id = ?`).get(authResult.userId) as any;
    return NextResponse.json({
      success: true,
      comment: { id: commentId, content: content.trim(), userId: authResult.userId,
        userName: user?.name || "Anonymous", createdAt: now },
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Job POST comment failed");
    return NextResponse.json({ error: "Failed to create comment" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/jobs/[jobId]", withTenant(GET));
export { GET_impl as GET };
const POST_impl = withRoute("POST /api/jobs/[jobId]", withTenant(POST));
export { POST_impl as POST };
const PUT_impl = withRoute("PUT /api/jobs/[jobId]", withTenant(PUT));
export { PUT_impl as PUT };
