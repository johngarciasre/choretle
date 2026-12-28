"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { cn } from "@/lib/utils";
import {
  PageShell,
  StatCard,
  Loading,
  Badge,
  Button,
  Card,
  PageHeader,
  Modal,
  Avatar,
} from "@/components/ui";
import {
  Award,
  Trophy,
  TrendingUp,
  TrendingDown,
  Flame,
  Clock,
  Star,
  BarChart3,
  CheckCircle2,
  ChevronRight,
  Camera,
  ListChecks,
  HandCoins,
  Ticket,
} from "lucide-react";
import { formatSignedPoints, LEDGER_KIND_LABELS, shouldShowPointsBadge, type LedgerKind } from "@/lib/points/display";
import { pointsVisibility } from "@/lib/points/visibility";
import {
  buildPointsSummary,
  isForgivenessKind,
  type ProfilePointsSummary,
} from "@/lib/points/profileSummary";
import {
  addDaysToLocalDate,
  calendarDateOf,
  localDateOf,
  todayIn,
} from "@/lib/schedule";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { BacklogSection, JobRows, type BacklogBlockShape, type BacklogJob } from "@/components/BacklogSection";
import {
  buildProfileView,
  type ProfileCompletion as JobCompletion,
  type ProfileStats as UserStats,
  type ProfileUser as UserProfile,
} from "@/lib/profile-view";

async function getViewer(): Promise<{
  householdId: string;
  householdTimezone: string;
  userId: string;
  showPoints: boolean;
  showCompetitive: boolean;
  canAuthor: boolean;
}> {
  const authRes = await fetch("/api/auth/me", { credentials: "include" });
  if (!authRes.ok) throw new Error("Not authenticated");
  const authData = await authRes.json();
  const householdId = authData.householdId;
  if (!householdId) throw new Error("No household ID");
  const visibility = pointsVisibility({
    pointsEnabled: Boolean(authData.pointsEnabled),
    leaderboardEnabled: Boolean(authData.leaderboardEnabled),
  });
  return {
    householdId,
    householdTimezone: authData.householdTimezone || "America/Los_Angeles",
    userId: authData.user?.id || "",
    showPoints: visibility.showPoints,
    showCompetitive: visibility.showCompetitive,
    canAuthor: Boolean(authData.canAuthor),
  };
}

interface ProfileCoupon {
  id: string;
  userId: string;
  kind: string;
  label: string;
  periodId: string | null;
  seasonIndex: number | null;
  usedAt: string | null;
  usedBy: string | null;
  usedByName: string | null;
}

const COUPON_KIND_LABELS: Record<string, string> = {
  unicorn_time: "Unicorn Time",
  leader_appreciation: "Leader Appreciation",
};

async function fileToAvatarDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) * 0.25, side, side, 0, 0, 256, 256);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

export default function UserProfilePage() {
  const authChecked = useAuthRedirect();
  const params = useParams();
  const userId = typeof params.id === "string" ? params.id : "";

  const [user, setUser] = useState<UserProfile>({
    id: userId,
    name: "Loading...",
    email: "",
    role: "child",
    pointsTotal: 0,
    createdAt: new Date().toISOString(),
  });
  const [stats, setStats] = useState<UserStats>({
    totalPoints: 0,
    pointsThisWeek: 0,
    pointsLastWeek: 0,
    jobsCompleted: 0,
    averagePointsPerJob: 0,
    streakDays: 0,
    longestStreak: 0,
  });
  const [completions, setCompletions] = useState<JobCompletion[]>([]);
  const [showAllCompletions, setShowAllCompletions] = useState(false);
  const [points, setPoints] = useState<ProfilePointsSummary>(() => buildPointsSummary({}));
  const [openJobs, setOpenJobs] = useState<BacklogJob[]>([]);
  const [backlog, setBacklog] = useState<BacklogBlockShape | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [viewerId, setViewerId] = useState("");
  const [householdTimezone, setHouseholdTimezone] = useState("America/Los_Angeles");
  const [showPoints, setShowPoints] = useState(true);
  const [showCompetitive, setShowCompetitive] = useState(true);
  const [canAuthor, setCanAuthor] = useState(false);
  const [coupons, setCoupons] = useState<ProfileCoupon[]>([]);
  const [couponPrompt, setCouponPrompt] = useState<{
    id: string;
    action: "redeem" | "void";
    label: string;
  } | null>(null);
  const [couponBusy, setCouponBusy] = useState(false);
  const [couponError, setCouponError] = useState("");
  const [photoDraft, setPhotoDraft] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState("");
  const [savingPhoto, setSavingPhoto] = useState(false);
  const [nowMs, setNowMs] = useState(0);

  const loadCoupons = useCallback(async () => {
    try {
      const res = await fetch(`/api/coupons?userId=${userId}`, { credentials: "include" });
      if (!res.ok) {
        setCoupons([]);
        return;
      }
      const data = await res.json();
      setCoupons(Array.isArray(data.coupons) ? data.coupons : []);
    } catch {
      setCoupons([]);
    }
  }, [userId]);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - User Profile";
    let cancelled = false;
    getViewer()
      .then((viewer) => {
        if (cancelled) return null;
        setViewerId(viewer.userId);
        setHouseholdTimezone(viewer.householdTimezone);
        setShowPoints(viewer.showPoints);
        setShowCompetitive(viewer.showCompetitive);
        setCanAuthor(viewer.canAuthor);
        void loadCoupons();
        return fetch(`/api/profile/${userId}?householdId=${viewer.householdId}`, { credentials: "include" });
      })
      .then((res) => {
        if (!res) return null;
        if (!res.ok) throw new Error(`Profile request failed: ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (cancelled || !data) return;
        const now = Date.now();
        const view = buildProfileView(data, now);
        setUser(view.user);
        setStats(view.stats);
        setCompletions(view.completions);
        setPoints(view.points);
        setOpenJobs(Array.isArray(data.jobs) ? data.jobs : []);
        setBacklog(data.backlog ?? null);
        setNowMs(now);
        setLoadError(false);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError(true);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, loadCoupons]);

  async function runCouponAction() {
    if (!couponPrompt) return;
    setCouponBusy(true);
    setCouponError("");
    try {
      const res = await fetch(`/api/coupons/${couponPrompt.id}/redeem`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: couponPrompt.action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCouponError(data.error || "Could not update this coupon.");
      }
      setCouponPrompt(null);
      await loadCoupons();
    } catch {
      setCouponError("Could not update this coupon. Try again.");
      setCouponPrompt(null);
    } finally {
      setCouponBusy(false);
    }
  }

  const categoryBreakdown = useMemo(() => {
    const map = new Map<string, { total: number; count: number }>();
    for (const c of completions) {
      const existing = map.get(c.category) || { total: 0, count: 0 };
      map.set(c.category, { total: existing.total + c.points, count: existing.count + 1 });
    }
    return Array.from(map.entries()).sort((a, b) => b[1].total - a[1].total);
  }, [completions]);

  const last7Days = useMemo(() => {
    const days: { date: string; weekday: string; points: number }[] = [];
    if (!nowMs) return days;
    const todayKey = todayIn(householdTimezone, new Date(nowMs));
    for (let i = 6; i >= 0; i--) {
      const dayKey = addDaysToLocalDate(todayKey, -i);
      const pts = completions
        .filter((c) => {
          const dt = new Date(c.completedAt);
          if (Number.isNaN(dt.getTime())) return false;
          return localDateOf(dt, householdTimezone) === dayKey;
        })
        .reduce((sum, c) => sum + c.points, 0);
      const weekday = calendarDateOf(dayKey).toLocaleDateString("en-US", { weekday: "short" });
      days.push({ date: dayKey, weekday, points: pts });
    }
    return days;
  }, [completions, nowMs, householdTimezone]);

  const maxDayPoints = useMemo(() => Math.max(...last7Days.map((d) => d.points), 1), [last7Days]);

  const canEditPhoto = viewerId !== "" && (viewerId === userId || canAuthor);
  const backHref = canAuthor ? "/dashboard" : "/jobs";
  const backLabel = canAuthor ? "Back to Dashboard" : "Back to Chores";

  async function pickPhotoFile(file: File | undefined) {
    if (!file) return;
    setPhotoError("");
    try {
      setPhotoDraft(await fileToAvatarDataUrl(file));
    } catch {
      setPhotoError("Couldn't read that picture. Try a JPG or PNG.");
    }
  }

  async function savePhoto(next: string | null) {
    setSavingPhoto(true);
    setPhotoError("");
    try {
      const res = await fetch(`/api/profile/${userId}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarUrl: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not save the photo.");
      setUser((current) => ({ ...current, avatarUrl: data.user?.avatarUrl || undefined }));
      setPhotoDraft(null);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "Could not save the photo.");
    } finally {
      setSavingPhoto(false);
    }
  }

  if (!authChecked) {
    return (
      <PageShell mode="playboard">
        <Loading label="Checking authentication..." />
      </PageShell>
    );
  }

  if (loading) {
    return (
      <PageShell mode="playboard">
        <Loading label="Loading profile..." />
      </PageShell>
    );
  }

  if (loadError || !user.id) {
    return (
      <PageShell mode="playboard">
        <Card variant="playboard" accent="coral" className="mx-auto max-w-md p-8 text-center space-y-4">
          <h2 className="font-display text-2xl font-bold text-ink">Couldn&apos;t load this profile</h2>
          <p className="text-ink-muted">The member may have been removed, or you may be offline.</p>
          <Button variant="ghost" href={backHref}>
            {backLabel}
          </Button>
        </Card>
      </PageShell>
    );
  }

  const weekTrend = stats.pointsThisWeek - stats.pointsLastWeek;
  const streakFlames = Array.from({ length: Math.min(stats.streakDays, 10) }, () => "\u{1F525}");

  return (
    <PageShell mode="playboard">
      <PageHeader
        title={user.name}
        subtitle={`${user.role} \u00B7 Joined ${new Date(user.createdAt).toLocaleDateString("en-US", { month: "short", year: "numeric" })}`}
        actions={
          <Button variant="ghost" href={backHref}>
            {backLabel}
          </Button>
        }
      />

      <div className="space-y-6">
        {/* Profile Hero */}
        <div className="bg-gradient-to-br from-coral via-bubblegum to-grape rounded-3xl border-2 border-ink/10 shadow-md relative overflow-hidden p-6 sm:p-8 text-white">
          <div className="absolute inset-0 opacity-10 bg-[radial-gradient(circle_at_30%_40%,rgba(255,255,255,0.3),transparent_50%)]" />

          <div className="relative flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6">
            <div className="relative shrink-0 self-start sm:self-auto">
              <div className="size-20 rounded-full flex items-center justify-center text-3xl font-bold bg-white/95 text-ink shadow-lg overflow-hidden">
                <Avatar
                  name={user.name}
                  userId={user.id}
                  avatarUrl={user.avatarUrl}
                  size="xl"
                  preferEmoji
                />
              </div>
              {canEditPhoto && (
                <button
                  type="button"
                  aria-label="Change profile photo"
                  onClick={() => {
                    setPhotoDraft(user.avatarUrl || "");
                    setPhotoError("");
                  }}
                  className="absolute -bottom-2 -right-2 size-11 rounded-full bg-white text-ink border-2 border-ink/10 shadow-md flex items-center justify-center hover:bg-cream transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <Camera size={18} />
                </button>
              )}
            </div>

            <div className="flex-1 min-w-0">
              <h2 className="font-display text-3xl sm:text-4xl font-bold truncate">{user.name}</h2>
              <p className="text-white/90 capitalize font-medium">{user.role}</p>
            </div>

            {showPoints && (
              <Badge
                status={points.negative ? "warning" : "points"}
                className="text-base sm:text-lg px-4 py-2 self-start sm:self-auto shrink-0"
              >
                {points.negative && <Star size={16} fill="currentColor" aria-hidden="true" />}
                {stats.totalPoints.toLocaleString()} pts
              </Badge>
            )}
          </div>

          {showPoints && points.negative && (
            <p className="relative mt-4 rounded-xl bg-ink/30 px-4 py-2 text-sm font-bold">
              Negative balance: this member owes {Math.abs(stats.totalPoints)} pts
              {points.forgivenTotal > 0
                ? ` (${points.forgivenTotal} pts of debt forgiven so far)`
                : ""}
              .
            </p>
          )}

          {stats.streakDays > 0 && (
            <div className="relative mt-6 flex flex-wrap items-center gap-2 sm:gap-3">
              <Flame size={20} />
              <span className="text-lg font-bold">{stats.streakDays} day streak</span>
              {streakFlames.length > 0 && (
                <span className="text-2xl leading-none ml-1">{streakFlames.join("")}</span>
              )}
            </div>
          )}
        </div>

        {/* Stats Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
          {showPoints && (
            <StatCard
              icon={<Trophy size={22} />}
              label="Total Points"
              value={stats.totalPoints.toLocaleString()}
              accent="coral"
            />
          )}
          {showPoints && (
            <StatCard
              icon={<HandCoins size={22} />}
              label="Helper Earnings"
              value={points.helperEarnings}
              accent="teal"
            />
          )}
          <StatCard
            icon={<CheckCircle2 size={22} />}
            label="Jobs Done"
            value={stats.jobsCompleted}
            accent="teal"
          />
          {showPoints && (
            <StatCard
              icon={<Star size={22} />}
              label="Avg / Job"
              value={stats.averagePointsPerJob.toFixed(1)}
              accent="sunny"
            />
          )}
          <StatCard
            icon={<Flame size={22} />}
            label="Best Streak"
            value={stats.longestStreak}
            accent="grape"
          />
        </div>

        {/* Open work */}
        {(openJobs.length > 0 || (backlog?.counts.total ?? 0) > 0) && (
          <section className="space-y-4">
            <div className="flex items-center gap-2">
              <ListChecks size={20} className="text-teal-ink" />
              <h3 className="font-display text-xl font-bold text-ink">Open Work</h3>
            </div>
            {openJobs.length > 0 && (
              <Card variant="playboard" accent="teal" className="p-3">
                <JobRows jobs={openJobs} showPoints={showPoints} />
              </Card>
            )}
            <BacklogSection backlog={backlog} showPoints={showPoints} />
          </section>
        )}

        {/* Weekly Trend */}
        {showPoints && weekTrend !== 0 && (
          <Card variant="playboard" accent={weekTrend > 0 ? "teal" : "grape"} className="p-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              {weekTrend > 0 ? <TrendingUp size={18} /> : <TrendingDown size={18} />}
              <span className="font-bold text-ink">
                {weekTrend > 0 ? "Up" : "Down"} {Math.abs(weekTrend)} pts vs last week
              </span>
            </div>
          </Card>
        )}

        {/* 7-Day Activity Chart (household timezone) */}
        {showPoints && completions.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <BarChart3 size={20} className="text-sunny-ink" />
              <h3 className="font-display text-xl font-bold text-ink">7-Day Activity</h3>
            </div>

            <Card variant="playboard" accent="sunny" className="p-5 sm:p-6">
              <div className="flex items-end gap-2 h-48">
                {last7Days.map((day) => (
                  <div
                    key={day.date}
                    data-day={day.date}
                    aria-label={`${day.date} (${day.weekday}): ${day.points} pts`}
                    className="flex-1 flex flex-col items-center gap-2 h-full justify-end"
                  >
                    <span className="text-xs font-bold text-ink-muted">
                      {day.points > 0 ? `${day.points}pts` : ""}
                    </span>
                    <div
                      className={`w-full rounded-t-xl transition-all duration-300 ${
                        day.points > 0 ? "bg-gradient-to-t from-teal to-sunny" : "bg-ink/10"
                      }`}
                      style={{
                        height: `${day.points > 0 ? Math.max((day.points / maxDayPoints) * 75, 10) : 5}%`,
                      }}
                    />
                    <span className="text-xs font-bold text-ink-muted">
                      {day.weekday.charAt(0)}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          </section>
        )}

        {/* Category Breakdown */}
        {showPoints && categoryBreakdown.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <Star size={20} className="text-grape" />
              <h3 className="font-display text-xl font-bold text-ink">Categories</h3>
            </div>

            <Card variant="playboard" accent="bubblegum" className="p-5 sm:p-6">
              <div className="space-y-4">
                {categoryBreakdown.map(([category, data]) => {
                  const pct = stats.totalPoints > 0 ? Math.min(100, (data.total / stats.totalPoints) * 100) : 0;
                  return (
                    <div key={category} className="flex items-center gap-4">
                      <span className="text-sm font-bold text-ink w-28 sm:w-32 truncate">{category}</span>
                      <div className="flex-1 h-3 rounded-full bg-ink/10 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-grape to-bubblegum"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="text-sm font-bold text-ink">{data.total} pts</span>
                      <span className="text-xs text-ink-muted">({data.count})</span>
                    </div>
                  );
                })}
              </div>
            </Card>
          </section>
        )}

        {/* Points History Timeline */}
        {showPoints && completions.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <Clock size={20} className="text-teal-ink" />
              <h3 className="font-display text-xl font-bold text-ink">Points History</h3>
            </div>

            <Card variant="playboard" accent="teal" className="p-5 sm:p-6">
              <div className="space-y-4">
                {(showAllCompletions ? completions : completions.slice(0, 8)).map((completion, index) => (
                  <div key={completion.id} className="flex items-center gap-3">
                    <div className="flex flex-col items-center gap-1">
                      <div
                        className={`size-3 rounded-full border-2 ${
                          index === 0 ? "bg-coral border-coral" : "bg-white border-teal/50"
                        }`}
                      />
                    </div>

                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold text-ink truncate">{completion.name}</p>
                      <p className="text-xs text-ink-muted">
                        {new Date(completion.completedAt).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                        })}
                        {" \u00B7 "}
                        {completion.category}
                      </p>
                    </div>

                    {shouldShowPointsBadge(completion.points) && (
                      <Badge status="points">+{completion.points} pts</Badge>
                    )}
                  </div>
                ))}

                {completions.length > 8 && (
                  <button
                    type="button"
                    onClick={() => setShowAllCompletions((v) => !v)}
                    className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-full text-sm font-bold text-grape hover:bg-grape-soft transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
                  >
                    {showAllCompletions ? "Show fewer" : `View all ${completions.length} completions`}
                    <ChevronRight
                      size={14}
                      className={showAllCompletions ? "rotate-90 transition-transform" : "transition-transform"}
                    />
                  </button>
                )}
              </div>
            </Card>
          </section>
        )}

        {/* Points Activity */}
        {showPoints && points.ledger.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <HandCoins size={20} className="text-grape" />
              <h3 className="font-display text-xl font-bold text-ink">Points Activity</h3>
            </div>

            <Card variant="playboard" accent="grape" className="p-5 sm:p-6">
              {points.forgivenTotal > 0 && (
                <p className="mb-4 rounded-xl bg-grape-soft px-4 py-2 text-sm font-bold text-grape-ink">
                  {points.forgivenTotal} pts of debt forgiven
                  {points.amnestyTotal > 0 && points.forgivenessTotal > 0
                    ? ` (${points.amnestyTotal} amnesty, ${points.forgivenessTotal} forgiveness)`
                    : ""}
                  .
                </p>
              )}
              <div className="space-y-3">
                {points.ledger.map((row) => {
                  const label = LEDGER_KIND_LABELS[row.kind as LedgerKind] ?? row.kind;
                  const forgiven = isForgivenessKind(row.kind);
                  return (
                    <div key={row.id} className="flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-bold text-ink">{label}</p>
                          {forgiven && (
                            <Badge status="info" className="text-xs">Forgiven</Badge>
                          )}
                          {row.cycle > 0 && (
                            <span className="text-xs text-ink-muted">cycle {row.cycle}</span>
                          )}
                        </div>
                        <p className="text-xs text-ink-muted truncate">
                          {row.createdAt
                            ? new Date(row.createdAt).toLocaleDateString("en-US", {
                                month: "short",
                                day: "numeric",
                                year: "numeric",
                              })
                            : ""}
                          {row.note ? ` · ${row.note}` : ""}
                          {row.source === "auto_forgiveness" ? " · automatic" : ""}
                        </p>
                      </div>
                      <span
                        className={cn(
                          "text-sm font-bold shrink-0",
                          row.points < 0 ? "text-coral-ink" : "text-teal-ink",
                        )}
                      >
                        {formatSignedPoints(row.points)} pts
                      </span>
                    </div>
                  );
                })}
              </div>
            </Card>
          </section>
        )}

        {/* Badges */}
        {showCompetitive && (
          <section className="space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <Award size={20} className="text-bubblegum-ink" />
              <h3 className="font-display text-xl font-bold text-ink">Badges</h3>
            </div>

            <Card variant="playboard" accent="sunny" className="p-5 sm:p-6">
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
                {[
                  { name: "First Task", icon: "\u{1F3AF}", earned: stats.jobsCompleted >= 1, desc: "Complete your first task" },
                  { name: "Hard Worker", icon: "💪", earned: stats.jobsCompleted >= 5, desc: "Complete 5 tasks" },
                  { name: "Streak Starter", icon: "\u{1F525}", earned: stats.streakDays >= 3, desc: "3-day streak" },
                  { name: "Point Master", icon: "\u{1F3C6}", earned: stats.totalPoints >= 100, desc: "Earn 100 points" },
                  { name: "Streak Pro", icon: "\u{1F525}", earned: stats.streakDays >= 7, desc: "7-day streak" },
                  { name: "Champion", icon: "\u{1F3C6}", earned: stats.totalPoints >= 500, desc: "Earn 500 points" },
                ].map((badge) => (
                  <div
                    key={badge.name}
                    className={cn(
                      "flex flex-col items-center gap-2 p-4 rounded-xl text-center transition-shadow border-2",
                      badge.earned
                        ? "bg-sunny-soft text-ink border-sunny shadow-sm"
                        : "bg-ink/5 border-transparent opacity-65",
                    )}
                  >
                    <span className="text-2xl" aria-hidden="true">{badge.earned ? badge.icon : "\u2B50"}</span>
                    <span className={cn("text-sm font-bold", badge.earned ? "text-ink" : "text-ink-muted")}>
                      {badge.name}
                    </span>
                    <span className="text-xs text-ink-muted">{badge.desc}</span>
                  </div>
                ))}
              </div>
            </Card>
          </section>
        )}

        {/* Coupon Wallet (ticket-styled) */}
        {coupons.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <Ticket size={20} className="text-grape" />
              <h3 className="font-display text-xl font-bold text-ink">Coupons</h3>
            </div>

            {couponError && (
              <p role="alert" className="rounded-xl bg-coral-soft px-4 py-2 text-sm font-bold text-coral-ink">
                {couponError}
              </p>
            )}

            <div className="space-y-3">
              {coupons.map((coupon) => {
                const isHolder = viewerId !== "" && viewerId === coupon.userId;
                const available = coupon.usedAt === null;
                return (
                  <div
                    key={coupon.id}
                    className={cn(
                      "flex flex-wrap items-center gap-4 rounded-2xl border-2 border-dashed bg-white px-5 py-4 shadow-sm",
                      available ? "border-grape/50" : "border-ink/15 opacity-75",
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-display font-bold text-ink">{coupon.label}</p>
                        <Badge status={coupon.kind === "unicorn_time" ? "info" : "neutral"}>
                          {COUPON_KIND_LABELS[coupon.kind] ?? coupon.kind}
                        </Badge>
                        {coupon.periodId && coupon.seasonIndex !== null && (
                          <Link
                            href={`/seasons/${coupon.periodId}/ceremony`}
                            className="text-xs font-bold text-grape hover:underline"
                          >
                            Season {coupon.seasonIndex}
                          </Link>
                        )}
                      </div>
                      <p className="text-xs text-ink-muted">
                        {available
                          ? "Available"
                          : `Used · by ${coupon.usedByName ?? "a leader"}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      {isHolder && available && (
                        <Button
                          variant="grape"
                          size="sm"
                          onClick={() => {
                            setCouponError("");
                            setCouponPrompt({
                              id: coupon.id,
                              action: "redeem",
                              label: coupon.label,
                            });
                          }}
                        >
                          Redeem
                        </Button>
                      )}
                      {canAuthor && available && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setCouponError("");
                            setCouponPrompt({
                              id: coupon.id,
                              action: "void",
                              label: coupon.label,
                            });
                          }}
                        >
                          Void
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <Modal
        open={Boolean(couponPrompt)}
        onClose={() => setCouponPrompt(null)}
        title={couponPrompt ? `${couponPrompt.action === "redeem" ? "Redeem" : "Void"} “${couponPrompt.label}”?` : ""}
        description={
          couponPrompt?.action === "redeem"
            ? "This marks the coupon as used. It cannot be undone."
            : "This marks the coupon used on the holder's behalf and records you as the voider."
        }
      >
        <div className="space-y-4">
          {couponError && (
            <p role="alert" className="rounded-xl bg-coral-soft px-3 py-2 text-sm font-bold text-coral-ink">
              {couponError}
            </p>
          )}
          <div className="flex flex-col sm:flex-row justify-end gap-2 pt-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setCouponPrompt(null)}
              disabled={couponBusy}
            >
              Cancel
            </Button>
            <Button
              variant={couponPrompt?.action === "redeem" ? "grape" : "danger"}
              size="sm"
              onClick={() => void runCouponAction()}
              disabled={couponBusy}
            >
              {couponBusy
                ? "Saving..."
                : couponPrompt?.action === "redeem"
                  ? "Redeem"
                  : "Void"}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={photoDraft !== null}
        onClose={() => setPhotoDraft(null)}
        title="Profile photo"
        description="Pick a picture of yourself. Only your household can see it."
      >
        <div className="space-y-4">
          {photoDraft && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={photoDraft}
              alt=""
              className="size-20 rounded-full object-cover mx-auto bg-cream border-2 border-ink/10"
            />
          )}
          <div className="flex flex-wrap items-center gap-3">
            <label className="min-h-11 inline-flex items-center px-4 py-2 rounded-full font-bold bg-white text-ink border-2 border-ink/15 hover:border-grape/40 cursor-pointer transition-colors">
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={(e) => pickPhotoFile(e.target.files?.[0])}
                disabled={savingPhoto}
              />
              Choose a file
            </label>
          </div>
          {photoError && <p role="alert" className="text-sm font-bold text-coral-ink">{photoError}</p>}
          <div className="flex flex-wrap gap-2 justify-end pt-2">
            {user.avatarUrl && (
              <Button variant="ghost" onClick={() => savePhoto(null)} disabled={savingPhoto}>
                Remove photo
              </Button>
            )}
            <Button variant="ghost" onClick={() => setPhotoDraft(null)} disabled={savingPhoto}>
              Cancel
            </Button>
            <Button variant="accent" onClick={() => savePhoto(photoDraft)} disabled={savingPhoto}>
              {savingPhoto ? "Saving..." : "Save"}
            </Button>
          </div>
        </div>
      </Modal>
    </PageShell>
  );
}
