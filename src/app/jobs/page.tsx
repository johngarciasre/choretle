"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Badge, Button, Card, EmptyState, PageShell, Loading, useToast } from "@/components/ui";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { pointsVisibility, type PointsVisibility } from "@/lib/points/visibility";
import { shouldShowPointsBadge } from "@/lib/points/display";
import { statusStyle } from "@/lib/statusColor";
import { Star, CheckCircle2, Clock3, ArrowRight, Trophy, Flame, AlertCircle } from "lucide-react";
import { formatRelativeTime } from "@/lib/relativeTime";

interface UpcomingJob {
  id: string;
  name: string;
  description: string | null;
  points: number;
  status: "todo" | "doing" | "under_review";
  dueDate: string | null;
  slateName: string | null;
  verifyRequired?: boolean;
}

interface Completion {
  name: string;
  points: number;
  completedAt: string;
}

interface KanbanData {
  upcoming: UpcomingJob[];
  recentCompletions: Completion[];
  stats: { points_total: number; weekly_done: number };
  streakDays: number;
  canApprove: boolean;
  visibility: PointsVisibility;
}

function getAffirmation(weeklyDone: number, streakDays: number): string {
  if (streakDays >= 7) return "You're on a 7-day streak — you're unstoppable! 🌟";
  if (streakDays >= 3) return "3 days in a row — you're doing great! 🔥";
  if (weeklyDone >= 5) return "5+ chores this week — amazing work! ⭐";
  if (weeklyDone >= 3) return "Great job tackling chores today! 🌟";
  if (weeklyDone >= 1) return "Nice work finishing a chore! Keep it up! 💪";
  return "Ready to tackle some chores today? You've got this! 🌟";
}

async function fetchKanban(): Promise<KanbanData> {
  const authRes = await fetch("/api/auth/me", { credentials: "include" });
  if (!authRes.ok) throw new Error("Not authenticated");
  const authData = await authRes.json();
  const householdId = authData.householdId;
  if (!householdId) throw new Error("No household ID");

  const res = await fetch(`/api/jobs/kanban?householdId=${householdId}`, { credentials: "include" });
  if (!res.ok) throw new Error("Failed to fetch kanban data");
  const data = await res.json();

  const userId = authData.user?.id || "";
  let streakDays = 0;
  try {
    const profileRes = await fetch(`/api/profile/${userId}?householdId=${householdId}`, {
      credentials: "include",
    });
    if (profileRes.ok) {
      const profileData = await profileRes.json();
      streakDays = profileData?.user?.streakCount || 0;
    }
  } catch {
    // streak days is bonus info, don't fail hard
  }

  return {
    upcoming: data.upcoming || [],
    recentCompletions: data.recentCompletions || [],
    stats: {
      points_total: data.stats?.points_total || 0,
      weekly_done: data.stats?.weekly_done || 0,
    },
    streakDays,
    canApprove: Boolean(authData.canApprove),
    visibility: pointsVisibility({
      pointsEnabled: Boolean(authData.pointsEnabled),
      leaderboardEnabled: Boolean(authData.leaderboardEnabled),
    }),
  };
}

export default function JobsPage() {
  const authChecked = useAuthRedirect();
  const { showToast } = useToast();
  const [data, setData] = useState<KanbanData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      setData(await fetchKanban());
    } catch {
      setData(null);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Today's Mission";
    void load();
  }, [load]);

  const moveJob = async (jobId: string, nextStatus: string) => {
    setBusyJobId(jobId);
    try {
      const res = await fetch(`/api/jobs/${jobId}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        showToast(body.error || "Could not update chore.", "error");
        return;
      }
      showToast(
        nextStatus === "done"
          ? "Nice work — chore finished!"
          : nextStatus === "under_review"
            ? "Sent for review!"
            : "Chore updated!",
        "success",
      );
      await load();
    } catch {
      showToast("Could not update chore.", "error");
    } finally {
      setBusyJobId(null);
    }
  };

  if (!authChecked) return <PageShell mode="playboard"><Loading label="Checking authentication..." /></PageShell>;
  if (loading) return <PageShell mode="playboard"><Loading label="Loading your chores..." /></PageShell>;
  if (loadError || !data) {
    return (
      <PageShell mode="playboard">
        <Card variant="playboard">
          <EmptyState
            icon={<AlertCircle className="size-8" aria-hidden="true" />}
            title="Couldn't load your chores"
            message="Please check your connection and try again."
            action={
              <Button variant="accent" onClick={() => void load()}>
                Try again
              </Button>
            }
          />
        </Card>
      </PageShell>
    );
  }

  const { upcoming, recentCompletions, stats, streakDays, canApprove, visibility } = data;
  const { showPoints } = visibility;
  const affirmation = getAffirmation(stats.weekly_done, streakDays);

  return (
    <PageShell mode="playboard">
      <div className="space-y-8">
        {/* Playboard Hero Banner */}
        <section className="rounded-3xl bg-accent text-accent-fg border-b-4 border-accent-lip p-6 sm:p-8 shadow-md">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
            <div className="space-y-3">
              <h1 className="font-display text-3xl sm:text-4xl font-bold leading-tight">
                Today&apos;s Mission
              </h1>
              <p className="text-base sm:text-lg font-semibold opacity-95">{affirmation}</p>
              <div className="flex flex-wrap items-center gap-4 text-sm font-bold">
                {showPoints && (
                  <span className="inline-flex items-center gap-1.5">
                    <Trophy size={16} aria-hidden="true" /> {stats.points_total.toLocaleString()} pts
                  </span>
                )}
                <span className="inline-flex items-center gap-1.5">
                  <Flame size={16} aria-hidden="true" /> {streakDays} day streak
                </span>
              </div>
              <div className="pt-1">
                <Button variant="ghost" size="sm" href="/my-jobs" className="min-h-11">
                  Open my board <ArrowRight size={15} aria-hidden="true" />
                </Button>
              </div>
            </div>
            <div className="flex sm:flex-col items-center gap-2 rounded-2xl bg-white/18 px-5 py-4 shrink-0 self-start sm:self-center">
              <span className="font-display text-3xl sm:text-4xl font-bold">{stats.weekly_done}</span>
              <span className="text-xs font-bold uppercase tracking-wide">This Week</span>
            </div>
          </div>
        </section>

        {/* Actionable chores FIRST */}
        <section className="space-y-4">
          <h2 className="flex items-center gap-2 font-display text-2xl font-bold text-ink">
            <Clock3 size={20} className="text-accent-ink" aria-hidden="true" />
            Next Up
          </h2>
          {upcoming.length === 0 ? (
            <Card variant="playboard" className="text-center py-10">
              <p className="font-display text-xl font-bold text-ink">All caught up! 🎉</p>
              <p className="mt-1 text-sm text-ink-muted">No chores pending right now — check back later.</p>
            </Card>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {upcoming.map((job) => (
                <Card key={job.id} variant="playboard" className="flex flex-col justify-between gap-4">
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Badge status={job.status}>{statusStyle(job.status).label}</Badge>
                      {showPoints && shouldShowPointsBadge(job.points) && (
                        <Badge status="points">{job.points} pts</Badge>
                      )}
                    </div>
                    <Link
                      href={`/jobs/${job.id}`}
                      className="block font-display text-xl font-bold text-ink hover:underline"
                    >
                      {job.name}
                    </Link>
                    {job.description && (
                      <p className="text-sm text-ink-muted line-clamp-2">{job.description}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted font-semibold">
                      {job.slateName && (
                        <span className="rounded-lg bg-cream px-2.5 py-1">{job.slateName}</span>
                      )}
                      {job.dueDate && (
                        <span>
                          {new Date(job.dueDate).toLocaleDateString("en-US", {
                            month: "short",
                            day: "numeric",
                            timeZone: "UTC",
                          })}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    {job.status === "todo" && (
                      <Button
                        variant="accent"
                        className="flex-1 min-h-11"
                        disabled={busyJobId === job.id}
                        onClick={() => void moveJob(job.id, "doing")}
                      >
                        Start
                      </Button>
                    )}
                    {job.status === "doing" && (
                      <Button
                        variant="primary"
                        className="flex-1 min-h-11"
                        disabled={busyJobId === job.id}
                        onClick={() =>
                          void moveJob(job.id, job.verifyRequired && !canApprove ? "under_review" : "done")
                        }
                      >
                        {job.verifyRequired && !canApprove ? "Submit for review" : "Done"}
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" href={`/jobs/${job.id}`} className="min-h-11">
                      Details
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </section>

        {/* Recently Completed BELOW actionable work */}
        {recentCompletions.length > 0 && (
          <section className="space-y-4">
            <h2 className="flex items-center gap-2 font-display text-2xl font-bold text-ink">
              <CheckCircle2 size={20} className="text-coral-ink" aria-hidden="true" />
              Recently Completed
            </h2>
            <div className="space-y-2.5">
              {recentCompletions.slice(0, 5).map((completion, index) => (
                <div
                  key={`${completion.name}-${index}`}
                  className="flex items-center justify-between gap-3 rounded-2xl bg-white border border-ink/10 px-4 py-3 shadow-xs"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-full shrink-0 flex items-center justify-center text-xs font-bold ${
                        index === 0 ? "bg-coral text-white" : "bg-ink/10 text-ink-muted"
                      }`}
                    >
                      {index + 1}
                    </div>
                    <div className="min-w-0">
                      <p className="font-bold text-ink truncate">{completion.name}</p>
                      <p className="text-xs text-ink-muted">{formatRelativeTime(completion.completedAt)}</p>
                    </div>
                  </div>
                  {showPoints && shouldShowPointsBadge(completion.points) && (
                    <Badge status="points">
                      <Star size={12} fill="currentColor" aria-hidden="true" />
                      {completion.points} pts
                    </Badge>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </PageShell>
  );
}
