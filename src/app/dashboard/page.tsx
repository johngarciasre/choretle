"use client";

import { useCallback, useEffect, useState } from "react";
import {
  PageShell,
  Card,
  Badge,
  Button,
  EmptyState,
  StatCard,
  PageHeader,
  Input,
  Select,
  Switch,
  FormField,
  useToast,
} from "@/components/ui";
import {
  ListChecks,
  Trophy,
  User,
  Plus,
  Loader2,
  Clock,
  CheckCircle2,
  AlertCircle,
  Star,
  Flame,
  Target,
  RefreshCw,
} from "lucide-react";
import { error } from "@/lib/logger";
import { isJobStatus, STATUS_STYLES, statusStyle } from "@/lib/statusColor";
import { BacklogSection, type BacklogBlockShape } from "@/components/BacklogSection";
import { pointsVisibility, type PointsVisibility } from "@/lib/points/visibility";
import { formatPoints, shouldShowPointsBadge } from "@/lib/points/display";
import { formatGenerateNowMessage } from "@/lib/generateNowCopy";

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
  lastRun: {
    startedAt: string;
    finishedAt: string | null;
    error: string | null;
    jobsCreated: number;
    unitsDone: number;
  } | null;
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

interface HouseholdMember {
  id: string;
  name: string;
  role: string;
}

export function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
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

function OneOffChoreForm({ onCreated }: { onCreated: () => Promise<void> }) {
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [name, setName] = useState("");
  const [points, setPoints] = useState<number | null>(null);
  const [assignedTo, setAssignedTo] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [verifyRequired, setVerifyRequired] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function handleToggle() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    setFormError(null);
    if (members.length > 0) return;
    try {
      const res = await fetch("/api/users", { credentials: "include" });
      if (!res.ok) return;
      const json = await res.json();
      setMembers(json.users || []);
    } catch {
      // Optional convenience list.
    }
  }

  async function handleCreate() {
    if (!name.trim() || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          name: name.trim(),
          points: points ?? 0,
          verifyRequired,
          assignedTo: assignedTo || undefined,
          dueDate: dueDate || undefined,
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || "Failed to create chore");
      }
      setName("");
      setPoints(null);
      setAssignedTo("");
      setDueDate("");
      setVerifyRequired(false);
      setOpen(false);
      await onCreated();
      showToast("One-off chore created.", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create chore";
      setFormError(msg);
      showToast(msg, "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="contents">
      <Button variant="grape" icon={<Plus size={16} />} onClick={handleToggle}>
        {open ? "Close" : "One-off Chore"}
      </Button>

      {open && (
        <Card variant="command" accent="coral" className="w-full p-5 space-y-4">
          <div>
            <h3 className="font-display text-lg font-bold text-ink">One-off chore</h3>
            <p className="text-sm text-ink-muted">
              A chore that happens once. Leave the assignee on “Anyone” so someone can grab it.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField label="Chore *" htmlFor="one-off-name" className="sm:col-span-2">
              <Input
                id="one-off-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Mow the lawn"
              />
            </FormField>

            <FormField
              label="Points"
              htmlFor="one-off-points"
              helperText={`Leave blank for a chore worth no points. ${formatPoints(points)}`}
            >
              <Input
                id="one-off-points"
                type="number"
                min={0}
                step={1}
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
              />
            </FormField>

            <FormField label="Assign to" htmlFor="one-off-assignee">
              <Select
                id="one-off-assignee"
                value={assignedTo}
                onChange={(e) => setAssignedTo(e.target.value)}
              >
                <option value="">Anyone — open to grab</option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField label="Due date" htmlFor="one-off-due">
              <Input
                id="one-off-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </FormField>

            <div className="sm:col-span-2 flex items-start justify-between gap-4 rounded-xl border border-ink/10 bg-ink/[0.02] p-3">
              <div>
                <span className="block text-sm font-bold text-ink">
                  Require verification on completion
                </span>
                <p className="text-xs text-ink-muted mt-0.5">
                  Require a leader or helper to approve this chore before it counts as done.
                </p>
              </div>
              <Switch
                aria-label="Require verification on completion"
                checked={verifyRequired}
                onCheckedChange={setVerifyRequired}
              />
            </div>
          </div>

          {formError && (
            <p role="alert" className="text-sm font-bold text-coral-ink">
              {formError}
            </p>
          )}

          <div className="flex gap-2">
            <Button variant="accent" onClick={handleCreate} disabled={saving || !name.trim()}>
              {saving ? "Saving..." : "Create Chore"}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}

function GenerateNow({ onGenerated }: { onGenerated: () => Promise<void> }) {
  const { showToast } = useToast();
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

      const copy = formatGenerateNowMessage(json);
      setMessage(copy);
      showToast(copy, "success");
      await onGenerated();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not generate today's chores";
      setMessage(msg);
      showToast(msg, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="contents">
      <Button variant="success" icon={<RefreshCw size={16} />} onClick={handleClick} disabled={busy}>
        {busy ? "Generating..." : "Generate now"}
      </Button>
      {message && <span className="self-center text-sm font-bold text-ink-muted">{message}</span>}
    </div>
  );
}

function ParentDashboard({
  data,
  canAuthor,
  showPoints,
  onRefresh,
}: {
  data: ParentData;
  canAuthor: boolean;
  showPoints: boolean;
  onRefresh: () => Promise<void>;
}) {
  return (
    <div className="space-y-7">
      {/* Compact KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard icon={<ListChecks size={22} />} label="Active Tasks" value={data.taskCount} accent="teal" />
        <StatCard icon={<Trophy size={22} />} label="Slates" value={data.slateCount} accent="grape" />
        <StatCard icon={<CheckCircle2 size={22} />} label="Completed (7d)" value={data.recentDone.length} accent="sunny" />
      </div>

      {/* Quick Actions */}
      <div className="flex flex-wrap gap-3 items-center">
        <Button variant="primary" href="/tasks/new" icon={<Plus size={16} />}>
          New Task
        </Button>
        <Button variant="ghost" href="/slates" icon={<Plus size={16} />}>
          New Slate
        </Button>
        <OneOffChoreForm onCreated={onRefresh} />
        {canAuthor && <GenerateNow onGenerated={onRefresh} />}
      </div>

      {canAuthor && (
        <p className="text-xs text-ink-muted -mt-4">
          {data.lastRun
            ? `Scheduler last ran ${data.lastRun.finishedAt ? formatRelative(data.lastRun.finishedAt) : "a while ago"}` +
              `${data.lastRun.error ? ` · last error: ${data.lastRun.error.slice(0, 120)}` : ""}`
            : "The scheduler has not run yet — “Generate now” does the same work on demand."}
        </p>
      )}

      <BacklogSection backlog={data.backlog} showPoints={showPoints} />

      {/* Active Lists */}
      <section>
        <h2 className="font-display text-xl font-bold text-ink mb-3">Active Task Lists</h2>
        {data.activeLists.length === 0 ? (
          <Card variant="command">
            <EmptyState
              icon={<ListChecks size={32} className="text-ink-muted" />}
              title="No active lists"
              message="Create tasks and slates, then generate a list to get started."
            />
          </Card>
        ) : (
          <div className="space-y-3">
            {data.activeLists.map((list) => {
              const total = list.total_jobs;
              const pct = total > 0 ? Math.round((list.done_count / total) * 100) : 0;
              const donePct = total > 0 ? (list.done_count / total) * 100 : 0;
              const reviewPct = total > 0 ? ((list.under_review_count ?? 0) / total) * 100 : 0;
              const doingPct = total > 0 ? (list.doing_count / total) * 100 : 0;
              return (
                <Card key={list.id} variant="command" accent="accent" className="p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div>
                      <h3 className="font-display text-lg font-bold text-ink">{list.name}</h3>
                      <span className="text-xs text-ink-muted">
                        {formatDate(list.start_date)}
                        {list.end_date ? ` – ${formatDate(list.end_date)}` : ""}
                      </span>
                    </div>
                    <Badge status={pct === 100 ? "done" : "neutral"}>
                      {pct}% complete
                    </Badge>
                  </div>

                  <div
                    className="bg-ink/10 rounded-full h-2.5 mb-3 overflow-hidden flex"
                    role="img"
                    aria-label={`${pct}% done, ${list.done_count} done, ${list.under_review_count ?? 0} under review, ${list.doing_count} doing, ${list.todo_count} to do`}
                  >
                    {list.done_count > 0 && (
                      <div
                        className={`h-full transition-all ${STATUS_STYLES.done.dot}`}
                        style={{ width: `${donePct}%` }}
                        title={`${list.done_count} done`}
                      />
                    )}
                    {(list.under_review_count ?? 0) > 0 && (
                      <div
                        className={`h-full transition-all ${STATUS_STYLES.under_review.dot}`}
                        style={{ width: `${reviewPct}%` }}
                        title={`${list.under_review_count} under review`}
                      />
                    )}
                    {list.doing_count > 0 && (
                      <div
                        className={`h-full transition-all ${STATUS_STYLES.doing.dot}`}
                        style={{ width: `${doingPct}%` }}
                        title={`${list.doing_count} doing`}
                      />
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm font-bold">
                      <span className={`inline-flex items-center gap-1.5 ${STATUS_STYLES.todo.text}`}>
                        <span className={`size-2.5 rounded-full shrink-0 ${STATUS_STYLES.todo.dot}`} aria-hidden="true" />
                        {list.todo_count} to do
                      </span>
                      <span className={`inline-flex items-center gap-1.5 ${STATUS_STYLES.doing.text}`}>
                        <span className={`size-2.5 rounded-full shrink-0 ${STATUS_STYLES.doing.dot}`} aria-hidden="true" />
                        {list.doing_count} doing
                      </span>
                      {(list.under_review_count ?? 0) > 0 && (
                        <span className={`inline-flex items-center gap-1.5 ${STATUS_STYLES.under_review.text}`}>
                          <span className={`size-2.5 rounded-full shrink-0 ${STATUS_STYLES.under_review.dot}`} aria-hidden="true" />
                          {list.under_review_count} under review
                        </span>
                      )}
                      <span className={`inline-flex items-center gap-1.5 ${STATUS_STYLES.done.text}`}>
                        <span className={`size-2.5 rounded-full shrink-0 ${STATUS_STYLES.done.dot}`} aria-hidden="true" />
                        {list.done_count} done
                      </span>
                      {list.lost_count > 0 && (
                        <span className={`inline-flex items-center gap-1.5 ${STATUS_STYLES.lost.text}`}>
                          <span className={`size-2.5 rounded-full shrink-0 ${STATUS_STYLES.lost.dot}`} aria-hidden="true" />
                          {list.lost_count} lost
                        </span>
                      )}
                    </div>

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
          <h2 className="font-display text-xl font-bold text-ink mb-3">Recent Completions</h2>
          <Card variant="command" accent="sunny" className="p-5">
            <ul className="divide-y divide-ink/10">
              {data.recentDone.slice(0, 8).map((item, i) => (
                <li key={i} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="text-ink font-bold truncate">
                    {item.name}
                    {item.user_name && (
                      <span className="text-ink-muted font-normal"> · {item.user_name}</span>
                    )}
                  </span>
                  <span className="text-ink-muted text-xs shrink-0">
                    {formatRelative(item.completed_at)}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}
    </div>
  );
}

function KidDashboard({ data, showPoints }: { data: KidData; showPoints: boolean }) {
  return (
    <div className="space-y-8">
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

      <section>
        <h2 className="font-display text-xl font-bold text-ink mb-4">Your Tasks</h2>
        {data.outstandingJobs.length === 0 && (data.backlog?.counts.total ?? 0) === 0 ? (
          <Card variant="playboard">
            <EmptyState
              icon={<CheckCircle2 size={32} className="text-teal-ink" />}
              title="All caught up!"
              message="No outstanding tasks. Check back later."
            />
          </Card>
        ) : (
          <div className="space-y-4">
            {data.outstandingJobs.map((job) => {
              const jobStatus = isJobStatus(job.status) ? job.status : "todo";
              const st = statusStyle(jobStatus);
              return (
                <Card
                  key={job.id}
                  variant="playboard"
                  accent={jobStatus === "doing" ? "grape" : jobStatus === "under_review" ? "sunny" : "teal"}
                  className="p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 mb-1.5">
                        <Badge status={jobStatus}>{st.label}</Badge>
                        {job.due_date && (
                          <Badge status="neutral">
                            <Clock size={12} /> Due {formatDate(job.due_date)}
                          </Badge>
                        )}
                      </div>
                      <h3 className="font-display text-lg font-bold text-ink">{job.name}</h3>
                      {job.description && (
                        <p className="text-sm text-ink-muted mt-1 line-clamp-2">{job.description}</p>
                      )}
                      {job.slate_name && (
                        <span className="text-xs text-ink-muted mt-1 block">From: {job.slate_name}</span>
                      )}
                    </div>
                    {showPoints && shouldShowPointsBadge(job.points) && (
                      <Badge status="points" className="shrink-0">
                        {job.points}
                      </Badge>
                    )}
                  </div>

                  <div className="flex gap-2 mt-3 justify-end">
                    {jobStatus === "todo" && (
                      <Button variant="grape" size="sm" href={`/jobs/${job.id}`}>
                        Start Task
                      </Button>
                    )}
                    {jobStatus === "doing" && (
                      <Button variant="success" size="sm" href={`/jobs/${job.id}`}>
                        Continue
                      </Button>
                    )}
                    {jobStatus === "under_review" && (
                      <Button variant="ghost" size="sm" href={`/jobs/${job.id}`}>
                        View
                      </Button>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <BacklogSection backlog={data.backlog} showPoints={showPoints} />

      {data.pendingVerification.length > 0 && (
        <section>
          <h2 className="font-display text-xl font-bold text-ink mb-4 flex items-center gap-2">
            <AlertCircle size={18} className="text-sunny-ink" />
            Needs Verification
          </h2>
          <Card variant="playboard" accent="sunny" className="p-5 space-y-3">
            {data.pendingVerification.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 bg-cream rounded-xl p-4 border border-ink/10"
              >
                <div>
                  <p className="font-bold text-ink">{item.name}</p>
                  <span className="text-xs text-ink-muted">{formatRelative(item.updated_at)}</span>
                </div>
                <div className="flex items-center gap-2">
                  {item.verification_requested === 1 && (
                    <Badge status="under_review">Awaiting review</Badge>
                  )}
                  {showPoints && shouldShowPointsBadge(item.points) && (
                    <Badge status="points">
                      {item.points}
                    </Badge>
                  )}
                </div>
              </div>
            ))}
          </Card>
        </section>
      )}

      {data.recentWins.length > 0 && (
        <section>
          <h2 className="font-display text-xl font-bold text-ink mb-4 flex items-center gap-2">
            <Star size={18} className="text-sunny-ink" />
            Recent Wins
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {data.recentWins.map((win, i) => (
              <Card key={i} variant="playboard" accent="grape" className="p-4 text-center">
                <Star size={16} className="text-sunny-ink mx-auto mb-2" />
                <p className="font-bold text-ink text-sm">{win.name}</p>
                {showPoints && shouldShowPointsBadge(win.points) && (
                  <p className="text-xs text-grape font-bold mt-1">{win.points} pts</p>
                )}
                <span className="text-xs text-ink-muted block mt-1">{formatRelative(win.date)}</span>
              </Card>
            ))}
          </div>
        </section>
      )}

      {(data.streakCount > 0 || data.currentStreak > 0) && (
        <section>
          <h2 className="font-display text-xl font-bold text-ink mb-4 flex items-center gap-2">
            <Flame size={18} className="text-coral-ink" />
            Streak Progress
          </h2>
          <Card variant="playboard" accent="coral" className="p-5">
            <div className="flex items-center justify-between mb-2">
              <span className="font-bold text-ink">
                Current streak: {data.currentStreak} day{data.currentStreak !== 1 ? "s" : ""}
              </span>
              <span className="text-sm text-ink-muted">Best: {data.streakCount}</span>
            </div>
            <div className="bg-coral-soft rounded-full h-3.5 overflow-hidden">
              <div
                className="h-3.5 bg-coral rounded-full transition-all"
                style={{ width: `${Math.min(data.currentStreak * 10, 100)}%` }}
              />
            </div>
            <p className="text-xs text-ink-muted mt-2">
              Keep completing tasks daily to maintain your streak!
            </p>
          </Card>
        </section>
      )}
    </div>
  );
}

async function checkAuthInternal() {
  try {
    const res = await fetch("/api/auth/me", { credentials: "include" });
    if (res.ok) {
      const data = await res.json();
      if (!data?.authenticated || !data?.user) {
        window.location.href = "/auth/signin";
        return null;
      }
      return {
        ...data.user,
        canAuthor: Boolean(data.canAuthor),
        visibility: pointsVisibility({
          pointsEnabled: Boolean(data.pointsEnabled),
          leaderboardEnabled: Boolean(data.leaderboardEnabled),
        }),
      };
    }
    window.location.href = "/auth/signin";
    return null;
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
    canAuthor: boolean;
    visibility: PointsVisibility;
  } | null>(null);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const loadDashboard = useCallback(async () => {
    const res = await fetch("/api/dashboard", { credentials: "include" });
    if (res.ok) {
      setData((await res.json()) as DashboardResponse);
    }
  }, []);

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
      <PageShell mode="command">
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="text-ink-muted font-bold flex items-center gap-3">
            <Loader2 size={24} className="animate-spin" /> Loading dashboard...
          </div>
        </div>
      </PageShell>
    );
  }

  if (!user) return null;

  const showPoints = user.visibility.showPoints;
  const isAuthor = Boolean(user.canAuthor);
  const mode = data?.kid ? "playboard" : "command";

  return (
    <PageShell mode={mode}>
      <div className="space-y-8">
        <PageHeader
          title={isAuthor ? "Household Command Center" : `${user.name}'s Dashboard`}
          subtitle={
            data?.kid
              ? "Complete chores, earn points, and track your streaks!"
              : "Manage tasks, slates, and monitor your household's progress."
          }
        />

        {data?.kid ? (
          <KidDashboard data={data.kid} showPoints={showPoints} />
        ) : data?.parent ? (
          <ParentDashboard
            data={data.parent}
            canAuthor={isAuthor}
            showPoints={showPoints}
            onRefresh={loadDashboard}
          />
        ) : (
          <Card variant={mode}>
            <EmptyState
              icon={<User size={32} className="text-ink-muted" />}
              title="No data yet"
              message={
                isAuthor
                  ? "Create tasks and slates to see your dashboard."
                  : "Start completing tasks to build your streak!"
              }
            />
          </Card>
        )}

        {/* Quick Links (authoring cards gated by canAuthor) */}
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {isAuthor ? (
            <>
              <Card variant="command" accent="grape" className="flex flex-col items-center text-center p-6">
                <Trophy className="text-grape size-9 mb-3" />
                <h2 className="font-display text-xl font-bold text-ink mb-2">Rotations</h2>
                <Button variant="grape" href="/rotations">View Rotations</Button>
              </Card>
              <Card variant="command" accent="teal" className="flex flex-col items-center text-center p-6">
                <ListChecks className="text-teal-ink size-9 mb-3" />
                <h2 className="font-display text-xl font-bold text-ink mb-2">Tasks</h2>
                <Button variant="success" href="/tasks">Manage Tasks</Button>
              </Card>
            </>
          ) : (
            <>
              <Card variant="playboard" accent="coral" className="flex flex-col items-center text-center p-6">
                <Target className="text-coral-ink size-9 mb-3" />
                <h2 className="font-display text-xl font-bold text-ink mb-2">Today&apos;s Mission</h2>
                <Button variant="accent" href="/jobs">Open Today&apos;s Mission</Button>
              </Card>
              <Card variant="playboard" accent="teal" className="flex flex-col items-center text-center p-6">
                <ListChecks className="text-teal-ink size-9 mb-3" />
                <h2 className="font-display text-xl font-bold text-ink mb-2">Household Board</h2>
                <Button variant="success" href="/my-jobs">Open Board</Button>
              </Card>
            </>
          )}
          <Card variant={mode} accent="sunny" className="flex flex-col items-center text-center p-6">
            <User className="text-sunny-ink size-9 mb-3" />
            <h2 className="font-display text-xl font-bold text-ink mb-2">Profile</h2>
            <Button variant="ghost" href={`/profile/${user.id}`}>View Profile</Button>
          </Card>
        </section>
      </div>
    </PageShell>
  );
}
