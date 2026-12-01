import { withTenant } from "@/lib/with-tenant";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { type AuthResult, canApprove, canAuthor, isRestrictedSession, verifyAuth } from "@/lib/auth";
import { seesHouseholdBoard } from "@/lib/boardScope";
import { getHouseholdBoardSettings } from "@/lib/db/service";
import { canTransition } from "@/lib/jobStatus";
import { completeJob } from "@/lib/jobCompletion";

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

/** DB rows are snake_case; the job API contract is camelCase. */
function serializeJob(job: any) {
  return {
    id: job.id, listId: job.list_id, name: job.name, description: job.description,
    points: job.points || 0, status: job.status,
    assignedTo: job.assigned_to || job.assignedTo,
    slateTaskId: job.slate_task_id || job.slateTaskId,
    completedAt: job.completed_at ? new Date(job.completed_at).toISOString() : null,
    dueDate: job.due_date || null,
    verifyRequired: !!job.verify_required,
    reviewedAt: job.reviewed_at ? new Date(job.reviewed_at).toISOString() : null,
  };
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
      return NextResponse.json({ error: "Access denied" }, { status: 403 });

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

    return NextResponse.json({
      id: job.id, listId: job.list_id, name: job.name, description: job.description,
      points: job.points || 0, status: job.status,
      assignedTo: job.assigned_to || job.assignedTo,
      slateTaskId: job.slate_task_id || job.slateTaskId,
      completedAt: job.completed_at ? new Date(job.completed_at).toISOString() : null,
      dueDate: job.due_date || null,
      verifyRequired: !!job.verify_required,
      reviewedAt: job.reviewed_at ? new Date(job.reviewed_at).toISOString() : null,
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

    // Grabbing an unassigned chore: the WHERE clause keeps the check and the
    // write in one step, so two kids racing for it cannot both win.
    if (claim) {
      const claimed = await rawDb.prepare(
        `UPDATE jobs SET assigned_to = ?, updated_at = ? WHERE id = ? AND assigned_to IS NULL AND status = 'todo'`
      ).run(authResult.userId, now, jobId);
      if (claimed.changes === 0) {
        return NextResponse.json({ error: "This chore has already been grabbed." }, { status: 409 });
      }
      await rawDb.prepare(
        `INSERT INTO job_history (id, job_id, action, details, user_id, created_at) VALUES (?, ?, 'claimed', ?, ?, ?)`
      ).run(`jh-${crypto.randomUUID()}`, jobId, "Grabbed from the open pool", authResult.userId, now);
      const grabbed = await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
      return NextResponse.json({ success: true, job: serializeJob(grabbed) });
    }

    if (!canTransition(job.status, status)) {
      return NextResponse.json(
        { error: `Invalid status change from "${job.status}" to "${status}"` },
        { status: 400 },
      );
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
    // written first so points go to whoever actually gets credit.
    if (assignedTo && assignedTo !== job.assigned_to) {
      await rawDb.prepare(`UPDATE jobs SET assigned_to = ?, updated_at = ? WHERE id = ?`).run(assignedTo, now, jobId);
    }

    if (status === "done") {
      // One implementation of "this job is done": status, completed_at, history
      // and points awarded exactly once. Shared with the tick.
      const completed = await completeJob(jobId, authResult.userId);
      return NextResponse.json({ success: true, job: serializeJob(completed.job) });
    }

    const updateFields: string[] = ["status = ?", "updated_at = ?"];
    const updateValues: any[] = [status, now];
    updateValues.push(jobId);
    await rawDb.prepare(`UPDATE jobs SET ${updateFields.join(", ")} WHERE id = ?`).run(...updateValues);

    const updatedJob = await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;

    if (status !== job.status) {
      await rawDb.prepare(
        `INSERT INTO job_history (id, job_id, action, details, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(`jh-${crypto.randomUUID()}`, jobId, `status_${job.status}_to_${status}`, `Status changed from ${job.status} to ${status}`, authResult.userId, now);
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
        `INSERT INTO reviews (id, household_id, job_id, kind, requested_by, status, created_at, updated_at)
         VALUES (?, ?, ?, 'completion', ?, 'pending', ?, ?)
         ON CONFLICT DO NOTHING`
      ).run(`rev-${crypto.randomUUID()}`, jobList.household_id, jobId, authResult.userId, now, now);
    }

    return NextResponse.json({
      success: true,
      job: serializeJob(updatedJob),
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

const GET_impl = withTenant(GET);
export { GET_impl as GET };
const POST_impl = withTenant(POST);
export { POST_impl as POST };
const PUT_impl = withTenant(PUT);
export { PUT_impl as PUT };
