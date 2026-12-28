import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { currentRequestId } from "@/db/tenant";
import { error } from "@/lib/logger.server";
import { verifyAuth, canAuthor, canApprove, isRestrictedSession } from "@/lib/auth";
import { seesHouseholdBoard } from "@/lib/boardScope";
import { getHouseholdBoardSettings } from "@/lib/db/service";
import { canTransition } from "@/lib/jobStatus";
import { completeJob } from "@/lib/jobCompletion";
import { advanceJobStatus } from "@/lib/jobAssignment";
import { applyReview } from "@/lib/review";
import { resolveJobPoints } from "@/lib/points/score";
import { loadPricingContext, pricingFor, priceForUser } from "@/lib/points/pricing";

/** A list is only usable when it belongs to the caller's household. */
async function listBelongsToHousehold(rawDb: any, listId: string, householdId: string): Promise<boolean> {
  const row = await rawDb.prepare(`SELECT id FROM lists WHERE id = ? AND household_id = ?`).get(listId, householdId);
  return !!row;
}

/**
 * One-off chores have no slate, but a job must belong to a list and every
 * household scope check goes through lists. Give each household one hidden list,
 * keyed by a slate_id no real slate uses, created the first time it is needed.
 */
async function getOrCreateOneOffList(rawDb: any, householdId: string): Promise<string> {
  const slateKey = `one-off-${householdId}`;
  const existing = await rawDb.prepare(
    `SELECT id FROM lists WHERE household_id = ? AND slate_id = ?`
  ).get(householdId, slateKey) as any;
  if (existing) return existing.id;

  const id = `list-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  await rawDb.prepare(
    `INSERT INTO lists (id, slate_id, household_id, name, start_date, end_date, period, status, created_at)
     VALUES (?, ?, ?, 'One-off chores', ?, NULL, 'one-off', 'active', ?)
     ON CONFLICT DO NOTHING`
  ).run(id, slateKey, householdId, now, now);

  const created = await rawDb.prepare(
    `SELECT id FROM lists WHERE household_id = ? AND slate_id = ?`
  ).get(householdId, slateKey) as any;
  return created.id;
}

async function GET(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const householdId = auth.householdId;
    const listId = request.headers.get("x-list-id") || request.nextUrl.searchParams.get("listId") || "";

    const rawDb = getDb();
    if (!rawDb) {
      return NextResponse.json([]);
    }

    // D13: a restricted session sees only its own work and the open pool,
    // unless the household shares its board. The detail route uses the same gate.
    const settings = await getHouseholdBoardSettings(householdId);
    const householdWide =
      !isRestrictedSession(auth) || seesHouseholdBoard(auth, settings.restrictedBoardScope);
    const scopeSql = householdWide ? "" : " AND (assigned_to IS NULL OR assigned_to = ?)";
    const scopeParams = householdWide ? [] : [auth.userId];

    // If listId is provided, fetch jobs for that specific list — but only ours.
    if (listId) {
      if (!(await listBelongsToHousehold(rawDb, listId, householdId))) {
        return NextResponse.json({ error: "List not found" }, { status: 404 });
      }
      const jobs = await rawDb
        .prepare(`SELECT * FROM jobs WHERE list_id = ?${scopeSql}`)
        .all(listId, ...scopeParams) as any[];
      return NextResponse.json(jobs);
    }

    // Otherwise, fetch all jobs for the household
    const jobsRaw = await rawDb.prepare(
      `SELECT j.*, s.name as slate_name, t.name as task_name, t.points as task_points,
              u.name as assignee_name
         FROM jobs j
         LEFT JOIN slate_tasks st ON j.slate_task_id = st.id
         LEFT JOIN slates s ON st.slate_id = s.id
         LEFT JOIN tasks t ON st.task_id = t.id
         LEFT JOIN users u ON j.assigned_to = u.id
         WHERE j.list_id IN (SELECT id FROM lists WHERE household_id = ?)`
        + (householdWide ? "" : " AND (j.assigned_to IS NULL OR j.assigned_to = ?)")
        + ` ORDER BY j.created_at DESC`
    ).all(householdId, ...scopeParams);

    return NextResponse.json(jobsRaw);
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Get jobs failed");
    return NextResponse.json({ error: "Failed to fetch jobs" }, { status: 500 });
  }
}

async function POST(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const body = await request.json();

    const rawDb = getDb();
    if (!rawDb) {
      return NextResponse.json({ error: "Database not available" }, { status: 503 });
    }

    // Authoring is leader-only, adult session only. Authorize before any write:
    // creating a one-off also creates the household's hidden list.
    if (!canAuthor(auth)) {
      return NextResponse.json({ error: "Parent access required" }, { status: 403 });
    }

    // Either branch may name an assignee, and it must be one of ours. Validate
    // before the one-off branch writes the hidden list.
    if (body?.assignedTo) {
      const member = await rawDb.prepare(
        `SELECT user_id FROM memberships WHERE user_id = ? AND household_id = ?`
      ).get(body.assignedTo, auth.householdId);
      if (!member) {
        return NextResponse.json({ error: "assignedTo must be a member of your household" }, { status: 400 });
      }
    }

    // No listId means a one-off chore, created directly instead of by a slate.
    const forList = Boolean(body?.listId);
    let listId = body?.listId as string | undefined;
    if (!listId) {
      if (!String(body?.name || "").trim()) {
        return NextResponse.json({ error: "name is required" }, { status: 400 });
      }
      if (body?.dueDate && isNaN(new Date(body.dueDate).getTime())) {
        return NextResponse.json({ error: "Invalid due date" }, { status: 400 });
      }
      listId = await getOrCreateOneOffList(rawDb, auth.householdId);
    } else if (!(await listBelongsToHousehold(rawDb, listId, auth.householdId))) {
      return NextResponse.json({ error: "List not found" }, { status: 404 });
    }

    // Adding a chore to a generated list is authoring, exactly like creating a
    // one-off; the check above already refused anyone who cannot author.
    // A job may point at a slate task, and that task must belong to this household.
    let slateTaskPoints: number | null = null;
    let slateTaskVerifyRequired = false;
    if (body.slateTaskId) {
      const slateTask = await rawDb.prepare(
        `SELECT COALESCE(st.points_override, t.points, 0) AS points,
                t.verify_required
           FROM slate_tasks st
           JOIN tasks t ON t.id = st.task_id
           JOIN slates s ON s.id = st.slate_id
          WHERE st.id = ? AND s.household_id = ?`
      ).get(body.slateTaskId, auth.householdId) as any;
      if (!slateTask) {
        return NextResponse.json({ error: "slateTaskId must belong to your household" }, { status: 400 });
      }
      slateTaskPoints = Number(slateTask.points) || 0;
      slateTaskVerifyRequired = Boolean(slateTask.verify_required);
    }

    const now = new Date().toISOString();
    const jobId = `job-${crypto.randomUUID()}`;
    // A list job attached to a slate task takes that task's points; the client
    // is never trusted with them. An ad-hoc job added to a leader's list, and a
    // one-off even when linked to a slate task, keep the leader's explicit
    // amount: §2.1 lets a one-off change that occurrence's base, and this path
    // is canAuthor-gated.
    const slateTaskId = body.slateTaskId || null;
    const assignedTo = body.assignedTo || null;
    const pointsBase = forList && slateTaskId
      ? slateTaskPoints ?? 0
      : Number.isFinite(Number(body.points)) ? Math.trunc(Number(body.points)) : 0;
    const verifyRequired = body.verifyRequired !== undefined
      ? Boolean(body.verifyRequired)
      : slateTaskVerifyRequired;

    // The manual path snapshots its pricing like generation does. A pool job has
    // no assignee, so no adjustment or boost can apply to it.
    const pricing = await loadPricingContext(
      rawDb,
      auth.householdId,
      slateTaskId ? [slateTaskId] : [],
    );
    const price = pricingFor(pricing)(slateTaskId ?? "", assignedTo);
    const points = resolveJobPoints(pointsBase, price.adjustment, price.boostPct);

    await rawDb.prepare(
      `INSERT INTO jobs (id, list_id, slate_task_id, assigned_to, assigned_by, name, description,
                         points, points_base, points_adjustment, points_bonus_pct,
                         verify_required, status, due_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?)`
    ).run(
      jobId,
      listId,
      slateTaskId,
      assignedTo,
      auth.userId,
      body.name || "",
      body.description || null,
      points,
      pointsBase,
      price.adjustment,
      price.boostPct,
      verifyRequired ? 1 : 0,
      body.dueDate ? new Date(body.dueDate).toISOString() : null,
      now,
      now,
    );

    const job = await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as any;
    return NextResponse.json(job);
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Create job failed");
    return NextResponse.json({ error: "Failed to create job" }, { status: 500 });
  }
}

async function PUT(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const body = await request.json();
    if (!body?.id || !body?.status) {
      return NextResponse.json({ error: "id and status are required" }, { status: 400 });
    }

    const rawDb = getDb();
    if (!rawDb) {
      return NextResponse.json({ error: "Database not available" }, { status: 503 });
    }

    const job = await rawDb.prepare(
      `SELECT j.*, l.household_id FROM jobs j JOIN lists l ON j.list_id = l.id WHERE j.id = ? AND l.household_id = ?`
    ).get(body.id, auth.householdId) as any;
    if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    // Writes stay personal: a restricted session may not move another member's
    // chore through the legacy collection route either.
    if (isRestrictedSession(auth) && job.assigned_to && job.assigned_to !== auth.userId) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    if (!canTransition(job.status, body.status)) {
      return NextResponse.json(
        { error: `Invalid status change from "${job.status}" to "${body.status}"` },
        { status: 400 },
      );
    }

    const now = new Date().toISOString();

    // F1: a pool job never reaches `under_review` or `done` unowned. This route
    // has no assignee field, so a leader must use the picker (409); a restricted
    // session taking the work is claimed to themselves, re-priced, and then the
    // submission proceeds. A restricted `done` falls through to `completeJob`,
    // which owns the same claim. An already-assigned job keeps the old rules.
    if (!job.assigned_to && (body.status === "under_review" || body.status === "done")) {
      if (body.status === "under_review") {
        if (canAuthor(auth)) {
          return NextResponse.json(
            { error: "Choose an assignee before submitting or completing this pool chore." },
            { status: 409 },
          );
        }
        const price = await priceForUser(rawDb, auth.householdId, job, auth.userId);
        const claimed = await rawDb.prepare(
          `UPDATE jobs
              SET assigned_to = ?, assigned_by = ?,
                  points_adjustment = ?, points_bonus_pct = ?,
                  points = ?, updated_at = ?
            WHERE id = ? AND assigned_to IS NULL AND status = ?`,
        ).run(
          auth.userId,
          auth.userId,
          price.adjustment,
          price.boostPct,
          price.points,
          now,
          body.id,
          job.status,
        );
        if (claimed.changes === 0) {
          return NextResponse.json(
            { error: "This chore changed while you were editing; refresh and try again." },
            { status: 409 },
          );
        }
        job.assigned_to = auth.userId;
        job.assigned_by = auth.userId;
        job.points_adjustment = price.adjustment;
        job.points_bonus_pct = price.boostPct;
        job.points = price.points;
      } else if (canAuthor(auth)) {
        return NextResponse.json(
          { error: "Choose an assignee before submitting or completing this pool chore." },
          { status: 409 },
        );
      }
    }

    // Chores that need verification can only be closed by a parent, exactly as
    // `PUT /api/jobs/[jobId]` enforces. Without this the legacy collection route
    // was the one way a restricted session could bypass the approval gate.
    if (body.status === "done" && job.verify_required && !canApprove(auth)) {
      return NextResponse.json(
        { error: "This chore needs a parent to approve it before it can be marked done." },
        { status: 403 },
      );
    }

    // `done` goes through the one payout path, or a chore could be finished
    // here with no `completed_at`, no history and no points — and then be
    // unpayable forever, because completeJob refuses an already-done job.
    if (body.status === "done") {
      const completed = await completeJob(body.id, auth.userId);
      if (!completed.job) {
        return NextResponse.json({ error: "Job not found" }, { status: 404 });
      }
      return NextResponse.json(completed.job);
    }

    // Send Back is a decision, not a bare status change: resolve the pending
    // completion proposal through the one writer, exactly as the job route
    // does. A bare write would leave a stale pending row, and the next
    // resubmission's `ON CONFLICT DO NOTHING` would keep paying the old asker.
    if (job.status === "under_review" && body.status === "doing") {
      const pending = (await rawDb
        .prepare(
          `SELECT id, requested_by FROM reviews WHERE job_id = ? AND kind = 'completion' AND status = 'pending'`,
        )
        .get(body.id)) as any;
      if (pending) {
        const decision = await applyReview(pending.id, "rejected", {
          actorId: auth.userId,
          source: auth.userId === pending.requested_by ? "requester" : "leader",
          reason: "sent back",
        });
        if (decision.applied) {
          const refreshed = await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(body.id) as any;
          return NextResponse.json(refreshed);
        }
        // Raced: somebody decided the row first. Fall through to the guarded
        // advance, which answers 409 against the now-changed job.
      }
    }

    // Re-assert the status read above: a job that completed or was retired in
    // between must not be moved back open by a stale request.
    const advanced = await advanceJobStatus(rawDb, body.id, job.status, body.status, now);
    if (!advanced) {
      return NextResponse.json(
        { error: "This chore changed while you were editing; refresh and try again." },
        { status: 409 },
      );
    }

    // The legacy collection route must leave the same audit trail as the job
    // route: the submitter of an `under_review` job is read back from here when
    // a legacy submission has no completion review.
    if (body.status !== job.status) {
      await rawDb.prepare(
        `INSERT INTO job_history (id, job_id, action, details, user_id, created_at, request_id) VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        `jh-${crypto.randomUUID()}`,
        body.id,
        `status_${job.status}_to_${body.status}`,
        `Status changed from ${job.status} to ${body.status}`,
        auth.userId,
        now,
        currentRequestId(),
      );
    }

    // A submission is reviewable through this route too: without the queue row,
    // the auto-claim above would leave the work with no reviewer to approve.
    // `ON CONFLICT DO NOTHING` mirrors the job route's resubmission guard.
    if (body.status === "under_review") {
      await rawDb.prepare(
        `INSERT INTO reviews (id, household_id, job_id, kind, requested_by, status, created_at, updated_at, request_id)
         VALUES (?, ?, ?, 'completion', ?, 'pending', ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      ).run(`rev-${crypto.randomUUID()}`, job.household_id, body.id, auth.userId, now, now, currentRequestId());
    }

    const updated = await rawDb.prepare(`SELECT * FROM jobs WHERE id = ?`).get(body.id) as any;
    return NextResponse.json(updated);
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Update job failed");
    return NextResponse.json({ error: "Failed to update job" }, { status: 500 });
  }
}

async function DELETE(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const body = await request.json();
    if (!body?.id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }

    const rawDb = getDb();
    if (!rawDb) {
      return NextResponse.json({ error: "Database not available" }, { status: 503 });
    }

    const result = await rawDb.prepare(
      `DELETE FROM jobs WHERE id = ? AND list_id IN (SELECT id FROM lists WHERE household_id = ?)`
    ).run(body.id, auth.householdId);

    if (result.changes === 0) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, deleted: body.id });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Delete job failed");
    return NextResponse.json({ error: "Failed to delete job" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/jobs", withTenant(GET));
export { GET_impl as GET };
const POST_impl = withRoute("POST /api/jobs", withTenant(POST));
export { POST_impl as POST };
const PUT_impl = withRoute("PUT /api/jobs", withTenant(PUT));
export { PUT_impl as PUT };
const DELETE_impl = withRoute("DELETE /api/jobs", withTenant(DELETE));
export { DELETE_impl as DELETE };
