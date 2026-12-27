"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Trophy, Calendar, ChevronRight, Lock, AlertCircle } from "lucide-react";
import {
  PageShell,
  PageHeader,
  Card,
  Badge,
  Button,
  EmptyState,
  PageLoader,
  Avatar,
} from "@/components/ui";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { pointsVisibility } from "@/lib/points/visibility";
import type { SeasonSummary, StandingRow } from "@/lib/awards/standings";

interface SeasonsResponse {
  enabled: boolean;
  current?: {
    period: { id: string; seasonIndex: number; startsOn: string; endsOn: string };
    standings: StandingRow[];
  } | null;
  past?: SeasonSummary[];
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function formatDayKey(key: string): string {
  const [, month, day] = key.split("-").map(Number);
  return `${MONTHS[month - 1]} ${day}`;
}

function formatRange(startsOn: string, endsOn: string): string {
  return `${formatDayKey(startsOn)} – ${formatDayKey(endsOn)}, ${endsOn.slice(0, 4)}`;
}

export default function SeasonsPage() {
  const authChecked = useAuthRedirect();
  const [data, setData] = useState<SeasonsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Seasons";
    let cancelled = false;
    async function load() {
      try {
        const authRes = await fetch("/api/auth/me", { credentials: "include" });
        if (!authRes.ok) throw new Error("Not authenticated");
        const authData = await authRes.json();
        const visibility = pointsVisibility({
          pointsEnabled: Boolean(authData.pointsEnabled),
          leaderboardEnabled: Boolean(authData.leaderboardEnabled),
        });
        if (!visibility.showCompetitive) {
          if (!cancelled) {
            setData({ enabled: false });
            setLoadError(false);
          }
          return;
        }

        const res = await fetch("/api/seasons", { credentials: "include" });
        if (!res.ok) throw new Error("Failed to fetch seasons");
        const json = await res.json();
        if (!cancelled) {
          setData(json);
          setLoadError(false);
        }
      } catch {
        if (!cancelled) {
          setLoadError(true);
          setData(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const retryLoad = () => {
    setLoading(true);
    setLoadError(false);
    setReloadKey((k) => k + 1);
  };

  if (!authChecked) {
    return (
      <PageShell mode="playboard">
        <PageLoader label="Checking authentication..." />
      </PageShell>
    );
  }
  if (loading) {
    return (
      <PageShell mode="playboard">
        <PageLoader label="Loading seasons..." />
      </PageShell>
    );
  }

  if (loadError || !data) {
    return (
      <PageShell mode="playboard">
        <PageHeader title="Seasons" />
        <Card variant="playboard">
          <EmptyState
            icon={<AlertCircle className="size-8" />}
            title="Couldn't load seasons"
            message="Something went wrong while fetching season standings."
            action={
              <Button variant="accent" onClick={retryLoad}>
                Try again
              </Button>
            }
          />
        </Card>
      </PageShell>
    );
  }

  if (!data.enabled) {
    return (
      <PageShell mode="playboard">
        <PageHeader title="Seasons" />
        <Card variant="playboard">
          <EmptyState
            icon={<Lock className="size-8" />}
            title="Seasons are off"
            message="Seasons appear when points, the leaderboard and awards are switched on."
          />
        </Card>
      </PageShell>
    );
  }

  const current = data.current ?? null;
  const past = data.past ?? [];

  return (
    <PageShell mode="playboard">
      <PageHeader title="Seasons" subtitle="Live standings now, frozen honours after the close." />

      {current ? (
        <section className="mb-8">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Trophy className="size-5 text-sunny-ink" />
            <h2 className="font-display text-xl font-bold text-ink">
              Season {current.period.seasonIndex}
            </h2>
            <Badge status="info">
              <Calendar className="size-3" />
              {formatRange(current.period.startsOn, current.period.endsOn)}
            </Badge>
          </div>

          <Card variant="playboard">
            {current.standings.length === 0 ? (
              <EmptyState icon={<Trophy className="size-8" />} title="No members yet" />
            ) : (
              <ul className="divide-y-2 divide-ink/5">
                {current.standings.map((row) => (
                  <li key={row.userId} className="flex items-center gap-3 py-3">
                    <span className="w-7 shrink-0 text-center font-display text-lg font-bold text-ink-muted">
                      {row.rank}
                    </span>
                    <Avatar
                      userId={row.userId}
                      name={row.name}
                      avatarUrl={row.avatarUrl}
                      preferEmoji
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-bold text-ink">{row.name}</p>
                      <p className="text-xs text-ink-muted">
                        {row.tasksCompleted} {row.tasksCompleted === 1 ? "task" : "tasks"} completed
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-display text-xl font-bold text-grape">{row.netPoints}</p>
                      <p className="text-xs text-ink-muted">net points</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      ) : (
        <Card variant="playboard" className="mb-8">
          <EmptyState
            icon={<Calendar className="size-8" />}
            title="No season is open"
            message="A new season opens on the next household day after a close."
          />
        </Card>
      )}

      <section>
        <h2 className="mb-3 font-display text-xl font-bold text-ink">Past seasons</h2>
        {past.length === 0 ? (
          <Card variant="playboard">
            <EmptyState
              icon={<Trophy className="size-8" />}
              title="No finished seasons yet"
              message="Once a season closes, its ceremony appears here."
            />
          </Card>
        ) : (
          <div className="space-y-3">
            {past.map((season) => (
              <Link
                key={season.id}
                href={`/seasons/${season.id}/ceremony`}
                className="flex items-center gap-3 rounded-2xl border-2 border-ink/10 bg-white p-4 shadow-sm transition hover:border-grape/40 hover:shadow-md min-h-16"
              >
                <Avatar
                  userId={season.id}
                  name={season.championName ?? "No champion"}
                  avatarUrl={season.championAvatarUrl}
                  preferEmoji
                />
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-ink">Season {season.seasonIndex}</p>
                  <p className="text-xs text-ink-muted">
                    {formatRange(season.startsOn, season.endsOn)}
                  </p>
                  <p className="mt-1 text-sm text-ink">
                    {season.championName ? `🏆 ${season.championName}` : "No champion"}
                  </p>
                </div>
                <ChevronRight className="size-5 shrink-0 text-ink-muted" />
              </Link>
            ))}
          </div>
        )}
      </section>
    </PageShell>
  );
}
