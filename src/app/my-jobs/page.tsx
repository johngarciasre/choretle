"use client";

import { useState, useEffect, useCallback } from "react";
import { PageShell, Badge, Card, EmptyState, PageLoader, Button, useToast } from "@/components/ui";
import KanbanBoard from "@/components/KanbanBoard";
import { BacklogSection, type BacklogBlockShape } from "@/components/BacklogSection";
import { Flame, Star, Trophy, CheckCircle2, Medal, Hand, PartyPopper } from "lucide-react";
import { MEDAL_DEFINITIONS } from "@/types/scoring";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { pointsVisibility, type PointsVisibility } from "@/lib/points/visibility";
import { shouldShowPointsBadge } from "@/lib/points/display";
import { statusStyle } from "@/lib/statusColor";

interface KanbanJob {
  id: string;
  name: string;
  description: string | null;
  points: number;
  status: "todo" | "doing" | "done" | "under_review";
  due_date: string | null;
  slate_name: string | null;
  verify_required?: number | null;
  assigned_to?: string | null;
  assignee_name?: string | null;
  /** Requester's name when a takeover is pending; `null` when none. */
  pendingTakeoverBy?: string | null;
}

interface RecentCompletion {
  name: string;
  points: number;
  completedAt: string;
}

interface GrabJob {
  id: string;
  name: string;
  description: string | null;
  points: number;
  due_date: string | null;
}

interface KanbanData {
  jobs: KanbanJob[];
  /** Older open work, split server-side on the household's clock (§10). */
  backlog?: BacklogBlockShape | null;
  available?: GrabJob[];
  recentCompletions: RecentCompletion[];
  stats: { points_total: number; weekly_done: number; jobsCompleted?: number };
}

interface EarnedMedal {
  type: string;
  level: string;
  earnedAt: string | null;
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

export default function MyJobsPage() {
  const authChecked = useAuthRedirect();
  const { showToast } = useToast();
  const [data, setData] = useState<KanbanData | null>(null);
  const [medals, setMedals] = useState<EarnedMedal[] | null>(null);
  const [visibility, setVisibility] = useState<PointsVisibility>({
    showPoints: true,
    showLeaderboard: true,
    showCompetitive: true,
  });
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [isRestricted, setIsRestricted] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Household Board - Choretle";
  }, []);

  const fetchKanban = useCallback(async () => {
    try {
      const authRes = await fetch("/api/auth/me", { credentials: "include" });
      if (!authRes.ok) throw new Error("Not authenticated");
      const authData = await authRes.json();
      setCurrentUserId(authData.user?.id ?? null);
      setIsRestricted(authData.kind === "kid" || authData.kind === "tablet_adult");
      const householdId = authData.householdId;
      if (!householdId) throw new Error("No household ID");
      setVisibility(
        pointsVisibility({
          pointsEnabled: Boolean(authData.pointsEnabled),
          leaderboardEnabled: Boolean(authData.leaderboardEnabled),
        }),
      );

      const res = await fetch(`/api/jobs/kanban?householdId=${householdId}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch kanban");
      const json = await res.json();
      setData(json);
    } catch (err) {
      console.error("Kanban fetch failed:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetch("/api/medals", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : { medals: [] }))
      .then((json) => setMedals(json.medals || []))
      .catch(() => setMedals([]));
  }, [refreshKey]);

  useEffect(() => {
    void fetchKanban();
  }, [fetchKanban, refreshKey]);

  const handleStatusChange = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const handleGrab = useCallback(
    async (jobId: string) => {
      try {
        const res = await fetch(`/api/jobs/${jobId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ claim: true }),
        });
        if (!res.ok) {
          const json = await res.json().catch(() => ({}));
          throw new Error(json.error || "This chore is no longer available.");
        }
        showToast("Grabbed — it's yours!", "success");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to grab chore", "error");
      } finally {
        setRefreshKey((k) => k + 1);
      }
    },
    [showToast],
  );

  if (!authChecked) return <PageShell mode="playboard"><PageLoader label="Checking authentication..." /></PageShell>;
  if (loading) return <PageShell mode="playboard"><PageLoader label="Loading board..." /></PageShell>;
  if (!data) {
    return (
      <PageShell mode="playboard">
        <EmptyState
          icon={<span className="text-2xl">📝</span>}
          title="Couldn't load the board"
          message="Try again in a moment."
          action={<Button variant="accent" onClick={() => setRefreshKey((k) => k + 1)}>Try again</Button>}
        />
      </PageShell>
    );
  }

  const backlogJobs = data.backlog?.jobs ?? [];
  const completedCount = data.jobs.filter((j) => j.status === "done").length;
  const lifetimeDone = data.stats.jobsCompleted ?? completedCount;
  const todoCount = data.jobs.filter((j) => j.status === "todo").length;
  const doingCount = data.jobs.filter((j) => j.status === "doing" || j.status === "under_review").length;
  const backlogOpen = (data.backlog?.counts.todo ?? 0) + (data.backlog?.counts.doing ?? 0);
  const available = data.available ?? [];
  const { showPoints, showCompetitive } = visibility;
  const allTodayDone =
    data.jobs.length + backlogJobs.length > 0 &&
    [...data.jobs, ...backlogJobs].every(
      (j) => j.status === "done" || j.status === "under_review",
    );

  // Badge achievements evaluated against lifetime completed count so progress persists daily
  const badges = [
    { name: "First Task", emoji: "\u{1F3AF}", earned: lifetimeDone >= 1, desc: "Complete your first chore" },
    { name: "Hard Worker", emoji: "\u{1F4AA}", earned: lifetimeDone >= 5, desc: "Finish 5 chores" },
    { name: "Point Master", emoji: "\u{1F3C6}", earned: data.stats.points_total >= 100, desc: "Earn 100 points" },
    { name: "Champion", emoji: "\u{1F451}", earned: data.stats.points_total >= 500, desc: "Earn 500 points" },
  ];

  const hasMedals = Boolean(medals && medals.length > 0);
  const visibleSummaryCards = [
    doingCount > 0 ? { key: "doing", label: statusStyle("doing").label, value: doingCount, cls: statusStyle("doing").text } : null,
    completedCount > 0 ? { key: "week", label: "This Week", value: data.stats.weekly_done, cls: statusStyle("done").text } : null,
    todoCount + backlogOpen > 0 ? { key: "todo", label: "Remaining", value: todoCount + backlogOpen, cls: statusStyle("todo").text } : null,
  ].filter(Boolean) as Array<{ key: string; label: string; value: number; cls: string }>;

  return (
    <PageShell mode="playboard">
      <div className="space-y-8">
        {/* Hero */}
        <section className="rounded-3xl bg-accent text-accent-fg border-b-4 border-accent-lip p-6 shadow-md">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 className="font-display text-3xl font-bold mb-1">Household Board</h1>
              <p className="text-sm font-semibold opacity-95">
                Tap the buttons on any chore to move it — or drag columns on desktop.
              </p>
              {allTodayDone && (
                <p className="mt-2 flex items-center gap-2 text-sm font-bold">
                  <PartyPopper size={16} aria-hidden="true" /> Everything is done today. Nice work!
                </p>
              )}
            </div>

            <div className="flex gap-5 shrink-0">
              {showPoints && (
                <div className="text-center">
                  <div className="flex items-center gap-1 justify-center">
                    <Star size={16} fill="currentColor" aria-hidden="true" />
                    <span className="font-display font-bold text-2xl">{data.stats.points_total}</span>
                  </div>
                  <span className="text-xs font-bold opacity-90">Total Points</span>
                </div>
              )}
              <div className="text-center">
                <div className="flex items-center gap-1 justify-center">
                  <CheckCircle2 size={16} aria-hidden="true" />
                  <span className="font-display font-bold text-2xl">{completedCount}</span>
                </div>
                <span className="text-xs font-bold opacity-90">Completed</span>
              </div>
            </div>
          </div>
        </section>

        {/* Open to grab */}
        {available.length > 0 && (
          <section className="space-y-4">
            <h2 className="font-display text-xl font-bold text-ink flex items-center gap-2">
              <Hand size={18} className="text-sunny-ink" aria-hidden="true" />
              Open to Grab
              <Badge status="neutral">{available.length}</Badge>
            </h2>
            <p className="text-sm text-ink-muted">
              These chores have nobody assigned yet. Grab one and it&apos;s yours.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {available.map((job) => (
                <Card key={job.id} variant="playboard" className="space-y-3">
                  <div>
                    <h3 className="font-display text-lg font-bold text-ink">{job.name}</h3>
                    {job.description && (
                      <p className="text-sm text-ink-muted mt-1 line-clamp-2">{job.description}</p>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    {showPoints && shouldShowPointsBadge(job.points) ? (
                      <Badge status="points">{job.points} pts</Badge>
                    ) : (
                      <span />
                    )}
                    <Button variant="accent" size="sm" className="min-h-11 px-4" onClick={() => void handleGrab(job.id)}>
                      Grab It
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          </section>
        )}

        {/* Kanban Board */}
        <section>
          <h2 className="font-display text-xl font-bold text-ink mb-4 flex items-center gap-2">
            Your Board
            {todoCount + backlogOpen > 0 && (
              <Badge status="neutral">{todoCount + backlogOpen} pending</Badge>
            )}
          </h2>

          <KanbanBoard
            jobs={data.jobs}
            onStatusChange={handleStatusChange}
            showPoints={showPoints}
            currentUserId={currentUserId}
            isRestricted={isRestricted}
          />
        </section>

        {/* Older open work */}
        <BacklogSection backlog={data.backlog} showPoints={showPoints} />

        {/* Summary strip */}
        {visibleSummaryCards.length > 0 && (
          <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {visibleSummaryCards.map((card) => (
              <Card key={card.key} variant="playboard" className="p-4 text-center">
                <span className="text-sm font-bold text-ink-muted block mb-1">{card.label}</span>
                <span className={`font-display text-2xl font-bold ${card.cls}`}>{card.value}</span>
              </Card>
            ))}
          </section>
        )}

        {/* Recent Awards */}
        {data.recentCompletions.length > 0 && (
          <section className="space-y-4">
            <h2 className="font-display text-xl font-bold text-ink flex items-center gap-2">
              <Trophy size={18} className="text-sunny-ink" aria-hidden="true" />
              Recent Awards
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {data.recentCompletions.map((win, i) => (
                <Card key={i} variant="playboard" className="p-4 flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-sunny-soft text-sunny-ink flex items-center justify-center shrink-0">
                    <Star size={16} aria-hidden="true" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-ink text-sm truncate">{win.name}</p>
                    <span className="text-xs text-ink-muted">{formatRelative(win.completedAt)}</span>
                  </div>
                  {showPoints && shouldShowPointsBadge(win.points) && (
                    <Badge status="points" className="shrink-0">
                      +{win.points} pts
                    </Badge>
                  )}
                </Card>
              ))}
            </div>
          </section>
        )}

        {/* Badge Achievements */}
        {showCompetitive && (
          <section className="space-y-4">
            <h2 className="font-display text-xl font-bold text-ink flex items-center gap-2">
              <Flame size={18} className="text-coral-ink" aria-hidden="true" />
              Badges
            </h2>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {badges.map((badge) => (
                <div
                  key={badge.name}
                  className={`flex flex-col items-center text-center p-5 rounded-2xl border-2 transition-all ${
                    badge.earned
                      ? "bg-sunny-soft border-sunny text-ink"
                      : "bg-white border-ink/10 opacity-60"
                  }`}
                >
                  <span className={`text-3xl mb-2 ${badge.earned ? "" : "grayscale"}`} aria-hidden="true">
                    {badge.earned ? badge.emoji : "\u2B50"}
                  </span>
                  <span className="font-bold text-sm text-ink">{badge.name}</span>
                  <span className="text-xs text-ink-muted mt-1">{badge.desc}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Medal Achievements — hidden when empty */}
        {showCompetitive && hasMedals && (
          <section className="space-y-4">
            <h2 className="font-display text-xl font-bold text-ink flex items-center gap-2">
              <Medal size={18} className="text-grape-ink" aria-hidden="true" />
              Medals
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {medals?.map((medal) => {
                const def = MEDAL_DEFINITIONS.find((d) => d.type === medal.type);
                if (!def) return null;
                const isEarned = medal.level !== "none";
                const levelColors: Record<string, string> = {
                  bronze: "bg-coral-soft border-coral/35",
                  silver: "bg-ink/8 border-ink/20",
                  gold: "bg-sunny-soft border-sunny",
                  diamond: "bg-grape-soft border-grape/40",
                };
                const levelEmojis: Record<string, string> = {
                  bronze: "\u{1F949}",
                  silver: "\u{1F948}",
                  gold: "\u{1F947}",
                  diamond: "\u{1F48E}",
                };

                return (
                  <div
                    key={medal.type}
                    className={`flex flex-col items-center text-center p-5 rounded-2xl border-2 transition-all ${
                      isEarned ? levelColors[medal.level] || "bg-sunny-soft border-sunny" : "bg-white border-ink/10 opacity-60"
                    }`}
                  >
                    <span className={`text-3xl mb-2 ${isEarned ? "" : "grayscale"}`} aria-hidden="true">
                      {isEarned ? levelEmojis[medal.level] : "\u2B50"}
                    </span>
                    <span className="font-bold text-sm text-ink">{def.name}</span>
                    <span className="text-xs text-ink-muted mt-1">{def.description}</span>
                    {isEarned && (
                      <Badge
                        status={medal.level === "diamond" ? "neutral" : medal.level === "gold" ? "points" : "info"}
                        className="mt-2"
                      >
                        {medal.level.charAt(0).toUpperCase() + medal.level.slice(1)}
                      </Badge>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </PageShell>
  );
}
