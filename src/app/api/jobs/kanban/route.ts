import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { verifyAuth } from "@/lib/auth";
import { error } from "@/lib/logger.server";
import { todayIn } from "@/lib/schedule";
import { splitBacklog } from "@/lib/backlog";
import { seesHouseholdBoard } from "@/lib/boardScope";
import { getHouseholdBoardSettings } from "@/lib/db/service";

async function GET(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const householdId = auth.householdId;
    const userId = auth.userId || request.headers.get("x-user-id") || "";

    if (!householdId) {
      return NextResponse.json({ error: "Household ID required" }, { status: 400 });
    }

    const rawDb = getDb();
    if (!rawDb) {
      return NextResponse.json({ jobs: [], backlog: { jobs: [], counts: { todo: 0, doing: 0, under_review: 0, total: 0 } } });
    }

    // D13: a restricted session's board is its own work unless the household
    // opted into a shared board. A leader's board is unchanged by the setting.
    const settings = await getHouseholdBoardSettings(householdId);
    const localDate = todayIn(settings.timezone);
    const householdWide = seesHouseholdBoard(auth, settings.restrictedBoardScope);

    // `lost` work is closed, not in progress, so it belongs on neither the board
    // nor in the backlog. Backlog itself is the split below: past-due open work,
    // decided on the household's clock (the browser cannot know that).
    const kanbanJobs = await rawDb.prepare(`
      SELECT j.id, j.name, j.description, j.points, j.status, j.due_date, j.verify_required,
        j.assigned_to, u.name as assignee_name,
        s.name as slate_name,
        (SELECT ru.name
           FROM reviews r
           JOIN users ru ON r.requested_by = ru.id
          WHERE r.job_id = j.id AND r.kind = 'takeover' AND r.status = 'pending'
          LIMIT 1) as pending_takeover_by
      FROM jobs j
      LEFT JOIN users u ON j.assigned_to = u.id
      LEFT JOIN slate_tasks st ON j.slate_task_id = st.id
      LEFT JOIN slates s ON st.slate_id = s.id
      WHERE ${householdWide ? "j.assigned_to IS NOT NULL" : "j.assigned_to = ?"}
        AND j.status <> 'lost'
        AND j.list_id IN (SELECT id FROM lists WHERE household_id = ?)
      ORDER BY
        CASE j.status WHEN 'todo' THEN 0 WHEN 'doing' THEN 1 WHEN 'under_review' THEN 2 WHEN 'done' THEN 3 ELSE 4 END,
        j.due_date ASC, j.created_at ASC
    `).all(...(householdWide ? [householdId] : [userId, householdId])) as any[];

    const { jobs: todayJobs, backlog } = splitBacklog(kanbanJobs || [], localDate);

    // The card marker wants the requester's name, not ids, and a job with no
    // pending takeover reads `null` so the client renders nothing. `LIMIT 1` is
    // exact: the partial unique index allows at most one pending takeover per
    // job. The field keeps the plan's name (`pendingTakeoverBy`) although its
    // neighbours here are snake_case; the board is its only consumer.
    const withTakeoverMarker = (rows: any[]) =>
      rows.map(({ pending_takeover_by, ...job }) => ({
        ...job,
        pendingTakeoverBy: pending_takeover_by ?? null,
      }));

    // Recent completions for awards display (last 30 days). Personal on purpose:
    // points and wins belong to the person earning them, whatever the board shows.
    const recentCompletions = await rawDb.prepare(`
      SELECT j.name, j.points, j.completed_at, u.name as assignee_name
      FROM jobs j
      LEFT JOIN users u ON j.assigned_to = u.id
      WHERE j.list_id IN (SELECT id FROM lists WHERE household_id = ?)
        AND j.assigned_to = ?
        AND j.status = 'done'
        AND j.completed_at IS NOT NULL
        AND j.completed_at >= now() - interval '30 days'
      ORDER BY j.completed_at DESC
      LIMIT 10
    `).all(householdId, userId) as any[];

    // Counts for the header. D10: a non-leader gets points and how many chores are
    // done, never a completion rate — there is deliberately no percentage here.
    const userStats = await rawDb.prepare(`
      SELECT points_total,
        (SELECT COUNT(*) FROM jobs WHERE assigned_to = ? AND status = 'done'
         AND completed_at >= now() - interval '7 days') as weekly_done
      FROM memberships WHERE user_id = ? AND household_id = ?
    `).get(userId, userId, householdId) as any;

    // "Next up" must agree with the split: the three oldest open jobs are, by
    // definition, the ones the backlog just set aside — so past-due rows are
    // filtered out here rather than advertised as next.
    const upcomingRows = await rawDb.prepare(`
      SELECT j.id, j.name, j.description, j.points, j.status, j.due_date,
        s.name as slate_name
      FROM jobs j
      LEFT JOIN slate_tasks st ON j.slate_task_id = st.id
      LEFT JOIN slates s ON st.slate_id = s.id
      WHERE j.assigned_to = ?
        AND j.list_id IN (SELECT id FROM lists WHERE household_id = ?)
        AND j.status IN ('todo', 'doing')
      ORDER BY j.due_date ASC, j.created_at ASC
    `).all(userId, householdId) as any[];
    const upcomingJobs = splitBacklog(upcomingRows || [], localDate).jobs.slice(0, 3);

    // Chores nobody owns yet — the grab pool for this household. Visible in both
    // scopes: it belongs to nobody, so "own work only" cannot hide it (D13).
    const availableJobs = await rawDb.prepare(`
      SELECT j.id, j.name, j.description, j.points, j.due_date,
        s.name as slate_name
      FROM jobs j
      LEFT JOIN slate_tasks st ON j.slate_task_id = st.id
      LEFT JOIN slates s ON st.slate_id = s.id
      WHERE j.assigned_to IS NULL
        AND j.status = 'todo'
        AND j.list_id IN (SELECT id FROM lists WHERE household_id = ?)
      ORDER BY j.due_date ASC, j.created_at ASC
    `).all(householdId) as any[];

    return NextResponse.json({
      jobs: withTakeoverMarker(todayJobs),
      backlog: { ...backlog, jobs: withTakeoverMarker(backlog.jobs) },
      available: availableJobs || [],
      recentCompletions: (recentCompletions || []).map((j: any) => ({
        name: j.name,
        points: j.points,
        completedAt: j.completed_at,
      })),
      upcoming: (upcomingJobs || []).map((j: any) => ({
        id: j.id,
        name: j.name,
        description: j.description,
        points: j.points,
        status: j.status,
        dueDate: j.due_date,
        slateName: j.slate_name,
      })),
      stats: userStats || { points_total: 0, weekly_done: 0 },
    });
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Kanban GET failed");
    return NextResponse.json({ error: "Failed to fetch kanban data" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/jobs/kanban", withTenant(GET));
export { GET_impl as GET };
