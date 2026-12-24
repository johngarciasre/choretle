"use client";

import { useEffect, useState } from "react";
import { PageShell } from "@/components/ui/PageShell";
import { Card } from "@/components/ui/Card";
import { Badge, Button, EmptyState } from "@/components/ui";
import { StatCard } from "@/components/ui/StatCard";
import {
  ListChecks, Trophy, User, Plus, Loader2,
  Clock, CheckCircle2, AlertCircle, Star, Flame, Target, RefreshCw,
} from "lucide-react";
import { error } from "@/lib/logger";
import { STATUS_STYLES } from "@/lib/statusColor";
import { BacklogSection, type BacklogBlockShape } from "@/components/BacklogSection";
import { pointsVisibility, type PointsVisibility } from "@/lib/points/visibility";
import { formatPoints, shouldShowPointsBadge } from "@/lib/points/display";
import { formatGenerateNowMessage } from "@/lib/generateNowCopy";

// ─── Types ──────────────────────────────────────────────────────────────

interface ActiveList {
  id: string;
  name: string;
  start_date: string;
  end_date: string | null;
  status: string;
  todo_count: number;
  doing_count: number;
  under_review_count?: number;
  done_count: number;
  lost_count: number;
  total_jobs: number;
}

interface ParentData {
  activeLists: ActiveList[];
  taskCount: number;
  slateCount: number;
  recentDone: Array<{ name: string; completed_at: string; user_name?: string }>;
  /** The scheduler's last finished run, or null before its first one (§12). */
  lastRun: {
    startedAt: string;
    finishedAt: string | null;
    error: string | null;
    jobsCreated: number;
    unitsDone: number;
  } | null;
  /** Open work older than the household's local today (§10). */
  backlog?: BacklogBlockShape | null;
}

interface KidOutstandingJob {
  id: string;
  name: string;
  description: string | null;
  points: number;
  status: string;
  due_date: string | null;
  slate_name: string | null;
}

interface KidPendingVerification {
  id: string;
  name: string;
  points: number;
  updated_at: string;
  verification_requested: number;
}

interface KidStats {
  points_total: number;
  weekly_done: number;
  monthly_done: number;
}

interface KidData {
  outstandingJobs: KidOutstandingJob[];
  /** Older open work, split server-side on the household's clock (§10). */
  backlog?: BacklogBlockShape | null;
  pendingVerification: KidPendingVerification[];
  recentWins: Array<{ name: string; points: number; date: string }>;
  stats: KidStats | null;
  streakCount: number;
  currentStreak: number;
}

interface DashboardResponse {
  parent: ParentData | null;
  kid: KidData | null;
}

// ─── Helpers ────────────────────────────────────────────────────────────

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

function formatRelative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

// ─── Parent View ────────────────────────────────────────────────────────

interface HouseholdMember {
  id: string;
  name: string;
  role: string;
}

/**
 * A one-off chore is a single job with no slate behind it. Leaving the assignee
 * on "Anyone" puts it in the household's open pool for someone to grab.
 */
function OneOffChoreForm() {
  const [open, setOpen] = useState(false);
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [name, setName] = useState("");
  // Blank means "worth nothing": the jobs column is NOT NULL, so an empty
  // field is sent as 0 rather than forcing a default price (plan §2.1).
  const [points, setPoints] = useState<number | null>(null);
  const [assignedTo, setAssignedTo] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleToggle() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (members.length > 0) return;
    try {
      const res = await fetch("/api/users", { credentials: "include" });
      if (!res.ok) return;
      const json = await res.json();
      setMembers(json.users || []);
    } catch {
      // The member list is a convenience; an open-to-grab chore still works.
    }
  }

  async function handleCreate() {
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          name: name.trim(),
          points: points ?? 0,
          assignedTo: assignedTo || undefined,
          dueDate: dueDate || undefined,
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || "Failed to create chore");
      }
      window.location.reload();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to create chore");
      setSaving(false);
    }
  }

  return (
    <div className="contents">
      <Button variant="grape" icon={<Plus size={16} />} onClick={handleToggle}>
        {open ? "Close" : "One-off Chore"}
      </Button>

      {open && (
        <Card accent="coral" className="w-full p-5 space-y-4">
          <div>
            <h3 className="font-display text-lg font-bold text-ink">One-off chore</h3>
            <p className="text-sm text-ink/60">
              A chore that happens once. Leave the assignee on “Anyone” so someone can grab it.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="one-off-name" className="block text-sm font-bold text-ink mb-1">
                Chore *
              </label>
              <input
                id="one-off-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Mow the lawn"
                className="w-full px-4 py-2.5 rounded-xl border-2 border-ink/15 bg-white font-bold text-ink focus:border-grape focus:outline-none"
                autoFocus
              />
            </div>

            <div>
              <label htmlFor="one-off-points" className="block text-sm font-bold text-ink mb-1">
                Points
              </label>
              <input
                id="one-off-points"
                type="number"
                min={0}
                value={points ?? ""}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw.trim() === "") {
                    setPoints(null);
                    return;
                  }
                  const parsed = Number(raw);
                  setPoints(Number.isFinite(parsed) ? parsed : null);
                }}
                placeholder="No points"
                className="w-full px-4 py-2.5 rounded-xl border-2 border-ink/15 bg-white font-bold text-ink focus:border-grape focus:outline-none"
              />
              <p className="mt-1 text-xs text-ink/60">
                Leave blank for a chore worth no points. {formatPoints(points)}
              </p>
            </div>

            <div>
              <label htmlFor="one-off-assignee" className="block text-sm font-bold text-ink mb-1">
                Assign to
              </label>
              <select
                id="one-off-assignee"
                value={assignedTo}
                onChange={(e) => setAssignedTo(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border-2 border-ink/15 bg-white font-bold text-ink focus:border-grape focus:outline-none"
              >
                <option value="">Anyone — open to grab</option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>{member.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="one-off-due" className="block text-sm font-bold text-ink mb-1">
                Due date
              </label>
              <input
                id="one-off-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border-2 border-ink/15 bg-white font-bold text-ink focus:border-grape focus:outline-none"
              />
            </div>
          </div>

          <div>
            <Button variant="primary" onClick={handleCreate} disabled={saving || !name.trim()}>
              {saving ? "Saving..." : "Create Chore"}
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}

/**
 * "Generate now": runs one household day on demand, through the same per-unit
 * function the scheduler's timer calls — generation, one missed occurrence per
 * slate, retirement. Never a second implementation of "make today's chores".
 */
function GenerateNow() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function handleClick() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/schedules/tick", { method: "POST", credentials: "include" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not generate today's chores");

      setMessage(formatGenerateNowMessage(json));
      setTimeout(() => window.location.reload(), 900);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Could not generate today's chores");
      setBusy(false);
    }
  }

  return (
    <div className="contents">
      <Button variant="success" icon={<RefreshCw size={16} />} onClick={handleClick} disabled={busy}>
        {busy ? "Generating..." : "Generate now"}
      </Button>
      {message && <span className="self-center text-sm font-bold text-ink/60">{message}</span>}
    </div>
  );
}

function ParentDashboard({ data, canAuthor, showPoints }: { data: ParentData; canAuthor: boolean; showPoints: boolean }) {
  return (
    <div className="space-y-8">
      {/* Stats Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard icon={<ListChecks size={24} />} label="Active Tasks" value={data.taskCount} accent="teal" />
        <StatCard icon={<Trophy size={24} />} label="Slates" value={data.slateCount} accent="grape" />
        <StatCard icon={<CheckCircle2 size={24} />} label="Completed (7d)" value={data.recentDone.length} accent="sunny" />
      </div>

      {/* Quick Actions */}
      <div className="flex flex-wrap gap-3">
        <Button variant="primary" href="/tasks/new" icon={<Plus size={16} />}>
          New Task
        </Button>
        <Button variant="ghost" href="/slates" icon={<Plus size={16} />}>
          New Slate
        </Button>
        <OneOffChoreForm />
        {canAuthor && <GenerateNow />}
      </div>

      {canAuthor && (
        <p className="text-xs text-ink/50 -mt-4">
          {data.lastRun
            ? `Scheduler last ran ${data.lastRun.finishedAt ? formatRelative(data.lastRun.finishedAt) : "a while ago"}` +
              `${data.lastRun.error ? ` · last error: ${data.lastRun.error.slice(0, 120)}` : ""}`
            : "The scheduler has not run yet — “Generate now” does the same work on demand."}
        </p>
      )}

      {/* §10: the leader dashboard is a backlog surface too. */}
      <BacklogSection backlog={data.backlog} showPoints={showPoints} />

      {/* Active Lists */}
      <section>
        <h2 className="font-display text-xl font-bold text-ink mb-4">Active Task Lists</h2>
        {data.activeLists.length === 0 ? (
          <EmptyState
            icon={<ListChecks size={32} className="text-ink/30" />}
            title="No active lists"
            message="Create tasks and slates, then generate a list to get started."
          />
        ) : (
          <div className="space-y-4">
            {data.activeLists.map((list) => {
              const pct = list.total_jobs > 0 ? Math.round((list.done_count / list.total_jobs) * 100) : 0;
              return (
                <Card key={list.id} accent="teal" className="p-5">
                  <div className="flex items-center justify-between mb-3">
                    <div>
                      <h3 className="font-display text-lg font-bold text-ink">{list.name}</h3>
                      <span className="text-xs text-ink/50">
                        {formatDate(list.start_date)}{list.end_date ? ` – ${formatDate(list.end_date)}` : ""}
                      </span>
                    </div>
                    <Badge status={pct === 100 ? "done" : pct > 0 ? "doing" : "todo"}>
                      {pct}% complete
                    </Badge>
                  </div>

                  {/* Progress bar */}
                  <div className="bg-ink/10 rounded-full h-3 mb-2 overflow-hidden">
                    <div
                      className="h-3 bg-teal rounded-full transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  {/* Job counts — colours come from the one status map (D12) */}
                  <div className="flex flex-wrap gap-4 text-sm font-bold">
                    <span className={STATUS_STYLES.todo.text}>● {list.todo_count} to do</span>
                    <span className={STATUS_STYLES.doing.text}>● {list.doing_count} doing</span>
                    {(list.under_review_count ?? 0) > 0 && (
                      <span className={STATUS_STYLES.under_review.text}>
                        ● {list.under_review_count} under review
                      </span>
                    )}
                    <span className={STATUS_STYLES.done.text}>● {list.done_count} done</span>
                    {list.lost_count > 0 && (
                      <span className={STATUS_STYLES.lost.text}>● {list.lost_count} lost</span>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex gap-2 mt-3 justify-end">
                    <Button variant="ghost" size="sm" href="/my-jobs">
                      View Jobs
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* Recent Completions */}
      {data.recentDone.length > 0 && (
        <section>
          <h2 className="font-display text-xl font-bold text-ink mb-4">Recent Completions</h2>
          <Card accent="sunny" className="p-5">
            <ul className="space-y-2">
              {data.recentDone.slice(0, 8).map((item, i) => (
                <li key={i} className="flex items-center justify-between text-sm">
                  <span className="text-ink/80 font-bold">{item.name}</span>
                  <span className="text-ink/40 text-xs">{formatRelative(item.completed_at)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}
    </div>
  );
}

// ─── Kid View ───────────────────────────────────────────────────────────

function KidDashboard({ data, showPoints }: { data: KidData; showPoints: boolean }) {
  return (
    <div className="space-y-8">
      {/* Stats Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {showPoints && (
          <StatCard icon={<Star size={20} />} label="Total Points" value={data.stats?.points_total ?? 0} accent="grape" />
        )}
        <StatCard icon={<Flame size={20} />} label="Day Streak" value={data.streakCount} accent="coral" />
        <StatCard icon={<CheckCircle2 size={20} />} label="Done (7d)" value={data.stats?.weekly_done ?? 0} accent="teal" />
        <StatCard
          icon={<Target size={20} />}
          label="Pending"
          value={data.outstandingJobs.length + (data.backlog?.counts.todo ?? 0) + (data.backlog?.counts.doing ?? 0)}
          accent="sunny"
        />
      </div>

      {/* Outstanding Tasks */}
      <section>
        <h2 className="font-display text-xl font-bold text-ink mb-4">Your Tasks</h2>
        {data.outstandingJobs.length === 0 && (data.backlog?.counts.total ?? 0) === 0 ? (
          <EmptyState
            icon={<CheckCircle2 size={32} className="text-teal/30" />}
            title="All caught up!"
            message="No outstanding tasks. Check back later."
          />
        ) : (
          <div className="space-y-4">
            {data.outstandingJobs.map((job) => {
              const isDoing = job.status === "doing";
              return (
                <Card key={job.id} accent={isDoing ? "grape" : "teal"} className="p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        {isDoing && (
                          <Badge status="doing" className="text-xs px-2 py-0.5">In Progress</Badge>
                        )}
                        {!isDoing && job.due_date && (
                          <Badge status="neutral" className="text-xs px-2 py-0.5">
                            <Clock size={10} /> Due {formatDate(job.due_date)}
                          </Badge>
                        )}
                      </div>
                      <h3 className="font-display text-lg font-bold text-ink">{job.name}</h3>
                      {job.description && (
                        <p className="text-sm text-ink/60 mt-1 line-clamp-2">{job.description}</p>
                      )}
                      {job.slate_name && (
                        <span className="text-xs text-ink/40 mt-1 block">From: {job.slate_name}</span>
                      )}
                    </div>
                    {showPoints && shouldShowPointsBadge(job.points) && (
                      <Badge status="points" className="shrink-0">
                        <Star size={10} fill="currentColor" /> {job.points}
                      </Badge>
                    )}
                  </div>

                  {/* Status buttons */}
                  <div className="flex gap-2 mt-3 justify-end">
                    {!isDoing && (
                      <Button variant="grape" size="sm" href={`/jobs/${job.id}`}>
                        Start Task
                      </Button>
                    )}
                    {isDoing && (
                      <Button variant="success" size="sm" href={`/jobs/${job.id}`}>
                        Continue
                      </Button>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* Older open work: collapsed, colour counts only, expandable. */}
      <BacklogSection backlog={data.backlog} showPoints={showPoints} />

      {/* Verification Queue */}
      {data.pendingVerification.length > 0 && (
        <section>
          <h2 className="font-display text-xl font-bold text-ink mb-4 flex items-center gap-2">
            <AlertCircle size={18} className="text-sunny" />
            Needs Verification
          </h2>
          <Card accent="sunny" className="p-5 space-y-3">
            {data.pendingVerification.map((item) => (
              <div key={item.id} className="flex items-center justify-between bg-white rounded-xl p-4 border-2 border-ink/10">
                <div>
                  <p className="font-bold text-ink">{item.name}</p>
                  <span className="text-xs text-ink/50">{formatRelative(item.updated_at)}</span>
                </div>
                <div className="flex items-center gap-2">
                  {item.verification_requested === 1 && (
                    <Badge status="warning" className="text-xs px-2 py-0.5">Awaiting parent</Badge>
                  )}
                  {showPoints && shouldShowPointsBadge(item.points) && (
                    <Badge status="points"><Star size={10} fill="currentColor" /> {item.points}</Badge>
                  )}
                </div>
              </div>
            ))}
          </Card>
        </section>
      )}

      {/* Recent Wins / Badges */}
      {data.recentWins.length > 0 && (
        <section>
          <h2 className="font-display text-xl font-bold text-ink mb-4 flex items-center gap-2">
            <Star size={18} className="text-sunny" />
            Recent Wins
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {data.recentWins.map((win, i) => (
              <Card key={i} accent="grape" className="p-4 text-center">
                <Star size={16} className="text-sunny mx-auto mb-2" />
                <p className="font-bold text-ink text-sm">{win.name}</p>
                {showPoints && shouldShowPointsBadge(win.points) && (
                  <div className="flex items-center justify-center gap-1 mt-1">
                    <Star size={10} fill="currentColor" className="text-grape" />
                    <span className="text-xs text-grape font-bold">{win.points} pts</span>
                  </div>
                )}
                <span className="text-xs text-ink/40 block mt-1">{formatRelative(win.date)}</span>
              </Card>
            ))}
          </div>
        </section>
      )}

      {/* Streak Progress */}
      {(data.streakCount > 0 || data.currentStreak > 0) && (
        <section>
          <h2 className="font-display text-xl font-bold text-ink mb-4 flex items-center gap-2">
            <Flame size={18} className="text-coral" />
            Streak Progress
          </h2>
          <Card accent="coral" className="p-5">
            <div className="flex items-center justify-between mb-2">
              <span className="font-bold text-ink">Current streak: {data.currentStreak} day{data.currentStreak !== 1 ? "s" : ""}</span>
              <span className="text-sm text-ink/60">Best: {data.streakCount}</span>
            </div>
            <div className="bg-coral/20 rounded-full h-4 overflow-hidden">
              <div
                className="h-4 bg-coral rounded-full transition-all"
                style={{ width: `${Math.min(data.currentStreak * 10, 100)}%` }}
              />
            </div>
            <p className="text-xs text-ink/50 mt-2">Keep completing tasks daily to maintain your streak!</p>
          </Card>
        </section>
      )}
    </div>
  );
}

// ─── Page Component ────────────────────────────────────────────────────

async function checkAuthInternal() {
  try {
    const res = await fetch("/api/auth/me", { credentials: "include" });
    if (res.ok) {
      const data = await res.json();
      if (!data?.authenticated || !data?.user) {
        window.location.href = "/auth/signin";
        return null;
      }
      // Authority comes from the server's predicate, never from a role literal.
      return {
        ...data.user,
        canAuthor: Boolean(data.canAuthor),
        visibility: pointsVisibility({
          pointsEnabled: Boolean(data.pointsEnabled),
          leaderboardEnabled: Boolean(data.leaderboardEnabled),
        }),
      };
    } else {
      window.location.href = "/auth/signin";
      return null;
    }
  } catch (e) {
    error({ err: e }, "Auth check failed");
    window.location.href = "/auth/signin";
    return null;
  }
}

export default function DashboardPage() {
  const [user, setUser] = useState<{
    id: string;
    email: string;
    role: string;
    name: string;
    canAuthor?: boolean;
    visibility?: PointsVisibility;
  } | null>(null);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Dashboard";
    let cancelled = false;
    (async () => {
      try {
        const u = await checkAuthInternal();
        if (cancelled || !u) return;
        setUser(u);
        const res = await fetch("/api/dashboard", { credentials: "include" });
        if (!cancelled && res.ok) {
          setData((await res.json()) as DashboardResponse);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <PageShell>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="text-ink/60 font-bold flex items-center gap-3">
            <Loader2 size={24} className="animate-spin" /> Loading dashboard...
          </div>
        </div>
      </PageShell>
    );
  }

  if (!user) return null;

  const role = user.role || "child";
  const showPoints = user.visibility?.showPoints ?? true;

  return (
    <PageShell>
      <div className="space-y-8">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display text-3xl font-bold text-ink">
              {role === "parent" ? "Parent Dashboard" : `${user.name}'s Dashboard`}
            </h1>
            <p className="text-ink/60 text-sm mt-1">
              {data?.kid
                ? "Complete chores, earn points, and track your streaks!"
                : "Manage tasks, slates, and monitor your household's progress."}
            </p>
          </div>
        </div>

        {/* The server decides which payload a session may have (D13, D26); the page
            renders what it was sent rather than re-deriving authority from a role. */}
        {data?.kid ? (
          <KidDashboard data={data.kid} showPoints={showPoints} />
        ) : data?.parent ? (
          <ParentDashboard data={data.parent} canAuthor={Boolean(user.canAuthor)} showPoints={showPoints} />
        ) : (
          <EmptyState
            icon={<User size={32} className="text-ink/30" />}
            title="No data yet"
            message={role === "parent" ? "Create tasks and slates to see your dashboard." : "Start completing tasks to build your streak!"}
          />
        )}

        {/* Quick Links */}
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Card accent="grape" className="flex flex-col items-center text-center p-6">
            <Trophy className="text-grape size-10 mb-4" />
            <h2 className="font-display text-xl font-bold text-ink mb-2">Rotations</h2>
            <Button variant="grape" href="/rotations">View Rotations</Button>
          </Card>
          <Card accent="teal" className="flex flex-col items-center text-center p-6">
            <ListChecks className="text-teal size-10 mb-4" />
            <h2 className="font-display text-xl font-bold text-ink mb-2">Tasks</h2>
            <Button variant="success" href="/tasks">Manage Tasks</Button>
          </Card>
          <Card accent="sunny" className="flex flex-col items-center text-center p-6">
            <User className="text-sunny size-10 mb-4" />
            <h2 className="font-display text-xl font-bold text-ink mb-2">Profile</h2>
            <Button variant="ghost" href={`/profile/${user.id}`}>View Profile</Button>
          </Card>
        </section>
      </div>
    </PageShell>
  );
}
