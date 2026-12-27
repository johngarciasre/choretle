"use client";

import { useEffect, useState } from "react";
import {
  PageShell,
  PageHeader,
  Card,
  Badge,
  StatCard,
  EmptyState,
  PageLoader,
  TagPill,
  Input,
} from "@/components/ui";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { isJobStatus, statusStyle, type JobStatus } from "@/lib/statusColor";
import { formatPoints, isNoPoints, shouldShowPointsBadge } from "@/lib/points/display";
import { addDaysToLocalDate, todayIn } from "@/lib/schedule";

interface JobRow {
  id: string;
  name?: string | null;
  task_name?: string | null;
  assigned_name?: string | null;
  assignedTo?: string | null;
  points?: number | null;
  status?: string;
  completed_at?: string | null;
  completedAt?: string | null;
  created_at?: string | null;
}

interface TaskStat {
  taskId: string;
  name?: string;
  total?: number;
  done?: number;
  taskName?: string;
  totalJobs?: number;
  completedJobs?: number;
  lost?: number;
  lostJobs?: number;
  completionRate?: number;
}

interface MemberStat {
  userId: string;
  name: string;
  totalPoints?: number;
  totalJobs?: number;
  doneJobs?: number;
  lostJobs?: number;
}

interface WallboardRow {
  name: string;
  total: number;
}

interface ReportResponse {
  type: string;
  date?: string;
  jobs?: JobRow[];
  stats?: Array<TaskStat | MemberStat>;
  startDate?: string;
  endDate?: string;
  data?: WallboardRow[];
}

type ReportType = "daily" | "done" | "task" | "task_completion" | "member" | "wallboard";

const TABS: Array<{ id: ReportType; label: string }> = [
  { id: "daily", label: "Daily" },
  { id: "done", label: "Done" },
  { id: "task", label: "Tasks" },
  { id: "task_completion", label: "Completion Rate" },
  { id: "member", label: "Members" },
  { id: "wallboard", label: "Wallboard" },
];

function jobLabel(job: JobRow): string {
  return job.task_name || job.name || "Untitled chore";
}

function jobPerson(job: JobRow): string | null {
  return job.assigned_name || job.assignedTo || null;
}

function jobCompletedAt(job: JobRow): string | null {
  return job.completed_at || job.completedAt || null;
}

function isDone(job: JobRow): boolean {
  return job.status ? job.status === "done" : !!jobCompletedAt(job);
}

function statusOf(job: JobRow): JobStatus {
  return isJobStatus(job.status) ? job.status : "todo";
}

function formatDay(value?: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  return isNaN(d.getTime()) ? "" : d.toLocaleDateString();
}

export default function ReportsPage() {
  const authChecked = useAuthRedirect();
  const [type, setType] = useState<ReportType>("daily");
  const [data, setData] = useState<ReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [householdTimezone, setHouseholdTimezone] = useState("America/Los_Angeles");
  const [startDate, setStartDate] = useState(() =>
    addDaysToLocalDate(todayIn("America/Los_Angeles"), -7),
  );
  const [endDate, setEndDate] = useState(() => todayIn("America/Los_Angeles"));
  const [showPoints, setShowPoints] = useState(true);
  const [showLeaderboard, setShowLeaderboard] = useState(true);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Reports";
    fetch("/api/auth/me", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((auth) => {
        if (!auth) return;
        setShowPoints(Boolean(auth.pointsEnabled));
        setShowLeaderboard(Boolean(auth.leaderboardEnabled));
        if (auth.householdTimezone) {
          const tz = String(auth.householdTimezone);
          setHouseholdTimezone(tz);
          const today = todayIn(tz);
          setEndDate(today);
          setStartDate(addDaysToLocalDate(today, -7));
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!showLeaderboard && type === "wallboard") setType("daily");
  }, [showLeaderboard, type]);

  useEffect(() => {
    if (!authChecked) return;
    let cancelled = false;

    (async () => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const params = new URLSearchParams({ type });
        if (type === "task_completion") {
          params.set("startDate", startDate);
          params.set("endDate", endDate);
        }
        const res = await fetch(`/api/reports?${params.toString()}`, { credentials: "include" });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Report request failed (${res.status})`);
        if (!cancelled) setData(body);
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : "Failed to load report");
          setData(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authChecked, type, startDate, endDate]);

  if (!authChecked) {
    return (
      <PageShell mode="command">
        <PageLoader label="Checking authentication..." />
      </PageShell>
    );
  }

  const report = data && data.type === type ? data : null;
  const jobs = report?.jobs ?? [];
  const doneJobs = jobs.filter(isDone);
  const pointsFromJobs = doneJobs.reduce((sum, j) => sum + (j.points ?? 0), 0);

  const taskStats = (
    type === "task" || type === "task_completion" ? report?.stats ?? [] : []
  ) as TaskStat[];
  const memberStats = (type === "member" ? report?.stats ?? [] : []) as MemberStat[];
  const wallboard = type === "wallboard" ? report?.data ?? [] : [];

  const scheduledTotal = taskStats.reduce((sum, t) => sum + (t.totalJobs ?? t.total ?? 0), 0);
  const scheduledDone = taskStats.reduce((sum, t) => sum + (t.completedJobs ?? t.done ?? 0), 0);
  const memberPoints = memberStats.reduce((sum, m) => sum + (m.totalPoints ?? 0), 0);
  const maxEndDay = todayIn(householdTimezone);

  return (
    <PageShell mode="command">
      <PageHeader title="Reports" subtitle="View your household's chore progress and achievements" />

      <div className="space-y-8">
        <section>
          <div className="flex flex-wrap gap-2 mb-6">
            {TABS.filter((tab) => showLeaderboard || tab.id !== "wallboard").map((tab) => (
              <TagPill key={tab.id} active={type === tab.id} onClick={() => setType(tab.id)}>
                {tab.label}
              </TagPill>
            ))}
          </div>

          {type === "task_completion" && (
            <div className="flex flex-wrap gap-4 mb-6 items-end">
              <label className="text-sm font-bold text-ink">
                From
                <Input
                  type="date"
                  value={startDate}
                  max={endDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="mt-1 w-auto"
                />
              </label>
              <label className="text-sm font-bold text-ink">
                To
                <Input
                  type="date"
                  value={endDate}
                  min={startDate}
                  max={maxEndDay}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="mt-1 w-auto"
                />
              </label>
            </div>
          )}

          {errorMsg ? (
            <Card variant="command">
              <EmptyState
                icon={<span className="text-2xl">⚠️</span>}
                title="Couldn't load this report"
                message={errorMsg}
              />
            </Card>
          ) : loading || !report ? (
            <PageLoader label="Loading report..." />
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {type === "member" ? (
                  <>
                    <StatCard icon={<span className="text-xl">👥</span>} label="Members" value={memberStats.length} accent="grape" />
                    {showPoints && (
                      <StatCard icon={<span className="text-xl">⭐</span>} label="Points Earned" value={memberPoints} accent="coral" />
                    )}
                  </>
                ) : type === "wallboard" ? (
                  <StatCard icon={<span className="text-xl">👥</span>} label="Members" value={wallboard.length} accent="teal" />
                ) : type === "task" || type === "task_completion" ? (
                  <>
                    <StatCard icon={<span className="text-xl">📋</span>} label="Jobs Scheduled" value={scheduledTotal} accent="grape" />
                    <StatCard icon={<span className="text-xl">✅</span>} label="Jobs Completed" value={scheduledDone} accent="teal" />
                    {type === "task" ? (
                      <StatCard icon={<span className="text-xl">🗂️</span>} label="Tasks" value={taskStats.length} accent="coral" />
                    ) : showPoints ? (
                      <StatCard icon={<span className="text-xl">⭐</span>} label="Points Earned" value={pointsFromJobs} accent="coral" />
                    ) : null}
                  </>
                ) : (
                  <>
                    {showPoints && (
                      <StatCard icon={<span className="text-xl">⭐</span>} label="Points Earned" value={pointsFromJobs} accent="coral" />
                    )}
                    <StatCard icon={<span className="text-xl">✅</span>} label="Jobs Completed" value={doneJobs.length} accent="teal" />
                    <StatCard icon={<span className="text-xl">🔄</span>} label="In Progress" value={jobs.filter((j) => j.status === "doing").length} accent="sunny" />
                  </>
                )}
              </div>

              {(type === "daily" || type === "done") && (
                <section className="mt-8">
                  <h2 className="font-display text-xl font-bold text-ink mb-4">
                    {type === "daily"
                      ? `Jobs for ${report.date ?? "today"}`
                      : "Completed in the last 7 days"}
                  </h2>
                  {jobs.length === 0 ? (
                    <Card variant="command">
                      <EmptyState
                        icon={<span className="text-2xl">📋</span>}
                        title={type === "daily" ? "Nothing scheduled" : "Nothing completed yet"}
                        message={
                          type === "daily"
                            ? "No chores are scheduled for this day."
                            : "Finish some chores and they will show up here."
                        }
                      />
                    </Card>
                  ) : (
                    <ul className="space-y-2">
                      {jobs.map((job) => {
                        const st = statusOf(job);
                        return (
                          <li key={job.id}>
                            <Card
                              variant="command"
                              accent={job.status === "done" ? "teal" : "sunny"}
                              className="p-4 flex flex-wrap justify-between items-center gap-3"
                            >
                              <div className="min-w-0">
                                <span className="font-bold text-ink">{jobLabel(job)}</span>
                                <span className="ml-2 text-ink-muted text-sm">
                                  {jobPerson(job) ? `for ${jobPerson(job)}` : "unassigned"}
                                  {type === "done" && jobCompletedAt(job)
                                    ? ` · ${formatDay(jobCompletedAt(job))}`
                                    : ""}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                {type === "done" ? (
                                  showPoints && shouldShowPointsBadge(job.points) ? (
                                    <Badge status="points">+{job.points} pts</Badge>
                                  ) : null
                                ) : (
                                  <>
                                    <Badge status={st}>{statusStyle(st).label}</Badge>
                                    {showPoints && isNoPoints(job.points) ? (
                                      <span className="text-xs text-ink-muted">
                                        {formatPoints(job.points)}
                                      </span>
                                    ) : showPoints && shouldShowPointsBadge(job.points) ? (
                                      <Badge status="points">{job.points} pts</Badge>
                                    ) : null}
                                  </>
                                )}
                              </div>
                            </Card>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              )}

              {(type === "task" || type === "task_completion") && (
                <section className="mt-8 space-y-6">
                  <h2 className="font-display text-xl font-bold text-ink mb-4">
                    {type === "task"
                      ? "Completion by task"
                      : `Completion Rates (${report.startDate ?? startDate} → ${report.endDate ?? endDate})`}
                  </h2>
                  {taskStats.length === 0 ? (
                    <Card variant="command">
                      <EmptyState
                        icon={<span className="text-2xl">📋</span>}
                        title="No tasks yet"
                        message="Create some chores to see completion rates."
                      />
                    </Card>
                  ) : (
                    <Card variant="command" className="p-5 space-y-4">
                      {taskStats.map((s) => {
                        const total = s.totalJobs ?? s.total ?? 0;
                        const done = s.completedJobs ?? s.done ?? 0;
                        const lost = s.lostJobs ?? s.lost ?? 0;
                        const live = Math.max(total - lost, 0);
                        const rate = s.completionRate;
                        return (
                          <div key={s.taskId} className="space-y-1.5">
                            <div className="flex items-baseline justify-between gap-3">
                              <span className="truncate text-sm font-bold text-ink">
                                {s.taskName || s.name}
                              </span>
                              <span className="shrink-0 flex items-baseline gap-2 text-sm tabular-nums">
                                <span className="text-ink-muted">
                                  {done}/{live}
                                  {lost > 0 ? ` · ${lost} lost` : ""}
                                </span>
                                {rate !== undefined && (
                                  <span className="font-bold text-ink">{rate}%</span>
                                )}
                              </span>
                            </div>
                            {rate !== undefined && (
                              <div
                                role="progressbar"
                                aria-label={`${s.taskName || s.name} completion`}
                                aria-valuenow={rate}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                className="h-2.5 rounded-full bg-ink/10 overflow-hidden"
                              >
                                <div
                                  className={`h-full rounded-full transition-all ${
                                    rate >= 75 ? "bg-teal" : rate >= 50 ? "bg-sunny" : "bg-ink/40"
                                  }`}
                                  style={{ width: `${rate}%` }}
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </Card>
                  )}

                  {type === "task_completion" && doneJobs.length > 0 && (
                    <div>
                      <h3 className="font-display text-xl font-bold text-ink mb-4 mt-6">
                        Completed Jobs
                      </h3>
                      <ul className="space-y-2">
                        {doneJobs.map((job) => (
                          <li key={job.id}>
                            <Card
                              variant="command"
                              accent="teal"
                              className="p-4 flex justify-between items-center gap-4"
                            >
                              <div className="min-w-0">
                                <span className="font-bold text-ink">{jobLabel(job)}</span>
                                <span className="ml-2 text-ink-muted text-sm">
                                  {jobPerson(job) ? `by ${jobPerson(job)}` : "unassigned"}
                                  {jobCompletedAt(job) ? ` · ${formatDay(jobCompletedAt(job))}` : ""}
                                </span>
                              </div>
                              {showPoints && shouldShowPointsBadge(job.points) && (
                                <Badge status="points">+{job.points} pts</Badge>
                              )}
                            </Card>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}

              {type === "member" && (
                <section className="mt-8">
                  <h2 className="font-display text-xl font-bold text-ink mb-4">Members</h2>
                  {memberStats.length === 0 ? (
                    <Card variant="command">
                      <EmptyState
                        icon={<span className="text-2xl">👥</span>}
                        title="No members"
                        message="Invite household members to see their progress."
                      />
                    </Card>
                  ) : (
                    <ul className="space-y-2">
                      {memberStats.map((member) => (
                        <li key={member.userId}>
                          <Card
                            variant="command"
                            accent="teal"
                            className="p-4 flex justify-between items-center gap-4"
                          >
                            <div className="min-w-0">
                              <span className="font-bold text-ink">{member.name}</span>
                              <span className="ml-2 text-ink-muted text-sm">
                                {member.doneJobs ?? 0}/
                                {Math.max((member.totalJobs ?? 0) - (member.lostJobs ?? 0), 0)} chores done
                                {(member.lostJobs ?? 0) > 0 ? ` · ${member.lostJobs} lost` : ""}
                              </span>
                            </div>
                            {showPoints && shouldShowPointsBadge(member.totalPoints ?? 0) && (
                              <Badge status="points">{member.totalPoints} pts</Badge>
                            )}
                          </Card>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {type === "wallboard" && showLeaderboard && (
                <section className="mt-8">
                  <h2 className="font-display text-xl font-bold text-ink mb-4">Wallboard</h2>
                  {wallboard.length === 0 ? (
                    <Card variant="command">
                      <EmptyState
                        icon={<span className="text-2xl">📊</span>}
                        title="No leaderboard data"
                        message="Assign some chores to see the wallboard populate."
                      />
                    </Card>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      {[...wallboard]
                        .sort((a, b) => b.total - a.total)
                        .map((entry) => (
                          <Card key={entry.name} variant="command" accent="teal" className="text-center">
                            <p className="font-display text-xl font-bold text-ink">{entry.name}</p>
                            <Badge status="points" className="mt-2 mx-auto">
                              {entry.total} chores
                            </Badge>
                          </Card>
                        ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </section>
      </div>
    </PageShell>
  );
}
