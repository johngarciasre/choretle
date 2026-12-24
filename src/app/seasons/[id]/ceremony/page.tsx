"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import confetti from "canvas-confetti";
import { Trophy, Lock, Sparkles, ChevronLeft } from "lucide-react";
import {
  PageShell,
  PageHeader,
  Card,
  Badge,
  Button,
  EmptyState,
  PageLoader,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { getAvatarEmoji } from "@/lib/avatar";
import type { SeasonSummary, StandingRow } from "@/lib/awards/standings";

interface CeremonyResponse {
  enabled: boolean;
  season: SeasonSummary;
  podium: StandingRow[];
  unicorn: StandingRow | null;
  participation: StandingRow[];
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

function Avatar({ userId, name, avatarUrl, size = "size-12" }: { userId: string; name: string; avatarUrl: string | null; size?: string }) {
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        className={cn(size, "rounded-full object-cover border-2 border-white shadow-sm")}
      />
    );
  }
  const { emoji, bgClass } = getAvatarEmoji(userId);
  return (
    <div
      className={cn(
        size,
        "rounded-full flex items-center justify-center text-2xl border-2 border-white shadow-sm",
        bgClass,
      )}
    >
      {emoji}
    </div>
  );
}

const PODIUM_STYLES: Record<number, { height: string; medal: string; label: string; border: string }> = {
  1: { height: "min-h-72", medal: "🥇", label: "1st", border: "border-sunny" },
  2: { height: "min-h-60", medal: "🥈", label: "2nd", border: "border-ink/30" },
  3: { height: "min-h-52", medal: "🥉", label: "3rd", border: "border-coral/60" },
};

export default function CeremonyPage() {
  const authChecked = useAuthRedirect();
  const params = useParams();
  const periodId = typeof params.id === "string" ? params.id : "";

  const [data, setData] = useState<CeremonyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const [replay, setReplay] = useState(0);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Season Ceremony";
    async function load() {
      try {
        const res = await fetch(`/api/seasons/${periodId}`, { credentials: "include" });
        if (res.status === 404) {
          setNotFound(true);
          return;
        }
        if (!res.ok) throw new Error("Failed to fetch ceremony");
        const json: CeremonyResponse = await res.json();
        if (!json.enabled) {
          setDisabled(true);
          return;
        }
        setData(json);
      } catch {
        setNotFound(true);
      } finally {
        setLoading(false);
      }
    }
    if (periodId) void load();
    else setLoading(false);
  }, [periodId]);

  // The animation plays once when the data arrives and again on every replay.
  useEffect(() => {
    if (!data) return;
    confetti({
      particleCount: 140,
      spread: 75,
      origin: { y: 0.62 },
      disableForReducedMotion: true,
    });
  }, [data, replay]);

  if (!authChecked) return <PageShell><PageLoader label="Checking authentication..." /></PageShell>;
  if (loading) return <PageShell><PageLoader label="Preparing the podium..." /></PageShell>;

  if (disabled) {
    return (
      <PageShell>
        <PageHeader title="Season ceremony" />
        <Card>
          <EmptyState
            icon={<Lock className="size-8" />}
            title="Seasons are off"
            message="Seasons appear when points, the leaderboard and awards are switched on."
          />
        </Card>
      </PageShell>
    );
  }

  if (notFound || !data) {
    return (
      <PageShell>
        <PageHeader title="Season ceremony" />
        <Card>
          <EmptyState
            icon={<Trophy className="size-8" />}
            title="Season not found"
            message="This ceremony may not exist, or the season is still open."
          />
        </Card>
      </PageShell>
    );
  }

  const byRank = (rank: number) => data.podium.find((row) => row.rank === rank);
  // Visual podium order is 2nd, 1st, 3rd; only the ranks that exist render.
  const podiumOrder = [byRank(2), byRank(1), byRank(3)].filter(
    (row): row is StandingRow => Boolean(row),
  );

  return (
    <PageShell>
      <div className="mb-2">
        <Link href="/seasons" className="inline-flex items-center gap-1 text-sm font-bold text-grape/80 hover:text-grape">
          <ChevronLeft className="size-4" />
          All seasons
        </Link>
      </div>
      <PageHeader
        title={`Season ${data.season.seasonIndex} ceremony`}
        subtitle={formatRange(data.season.startsOn, data.season.endsOn)}
        actions={
          <Button variant="grape" onClick={() => setReplay((count) => count + 1)}>
            Replay
          </Button>
        }
      />

      {/* The keyframe lives in globals.css; keying on `replay` restarts it. */}
      <section className="mb-8 rounded-3xl bg-gradient-to-b from-grape/10 to-transparent p-4 sm:p-6">
        <div className="flex items-end justify-center gap-3 sm:gap-6">
          {podiumOrder.map((row, index) => {
            const rank = row.rank ?? 0;
            const style = PODIUM_STYLES[rank] ?? PODIUM_STYLES[3];
            return (
              <div
                key={`${row.userId}-${replay}`}
                className={cn(
                  "podium-rise flex w-28 flex-col items-center justify-end rounded-3xl border-2 bg-white p-3 text-center shadow-md sm:w-44 sm:p-4",
                  style.height,
                  style.border,
                )}
                style={{ animationDelay: `${index * 120}ms` }}
              >
                <span className="text-3xl">{style.medal}</span>
                <div className="mt-2">
                  <Avatar userId={row.userId} name={row.name} avatarUrl={row.avatarUrl} />
                </div>
                <p className="mt-2 max-w-full truncate font-bold text-ink">{row.name}</p>
                <p className="font-display text-xl font-bold text-grape">{row.netPoints}</p>
                <Badge status={rank === 1 ? "points" : "neutral"}>{style.label}</Badge>
                <Link
                  href={`/seasons/${data.season.id}/certificate/${row.userId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 text-xs font-bold text-grape hover:underline"
                >
                  Certificate
                </Link>
              </div>
            );
          })}
        </div>
        {podiumOrder.length === 0 && (
          <EmptyState icon={<Trophy className="size-8" />} title="No podium this season" />
        )}
      </section>

      {data.unicorn && (
        <Card className="mb-8 border-2 border-grape/40 bg-gradient-to-r from-grape/15 via-bubblegum/15 to-sunny/20">
          <div className="flex items-center gap-4">
            <div className="text-4xl">🦄</div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-xl font-bold text-ink">Unicorn</h2>
                <Badge status="info">
                  <Sparkles className="size-3" />
                  Most management points
                </Badge>
              </div>
              <p className="mt-1 flex items-center gap-2 font-bold text-ink">
                <Avatar userId={data.unicorn.userId} name={data.unicorn.name} avatarUrl={data.unicorn.avatarUrl} size="size-8" />
                {data.unicorn.name}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-display text-2xl font-bold text-grape">{data.unicorn.netPoints}</p>
              <p className="text-xs text-ink/50">
                net points · {data.unicorn.tasksCompleted} {data.unicorn.tasksCompleted === 1 ? "task" : "tasks"}
              </p>
            </div>
          </div>
        </Card>
      )}

      <section>
        <h2 className="mb-3 font-display text-xl font-bold text-ink">Everyone who played</h2>
        <Card>
          {data.participation.length === 0 ? (
            <EmptyState icon={<Trophy className="size-8" />} title="No participants" />
          ) : (
            <ul className="divide-y-2 divide-ink/5">
              {data.participation.map((row) => (
                <li key={row.userId} className="flex items-center gap-3 py-2.5">
                  <Avatar userId={row.userId} name={row.name} avatarUrl={row.avatarUrl} size="size-9" />
                  <p className="min-w-0 flex-1 truncate font-bold text-ink">{row.name}</p>
                  <p className="shrink-0 text-sm text-ink/50">
                    {row.tasksCompleted} {row.tasksCompleted === 1 ? "task" : "tasks"}
                  </p>
                  <p className="w-14 shrink-0 text-right font-display text-lg font-bold text-grape">
                    {row.netPoints}
                  </p>
                  <Link
                    href={`/seasons/${data.season.id}/certificate/${row.userId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 text-xs font-bold text-grape hover:underline"
                  >
                    Certificate
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>
    </PageShell>
  );
}
