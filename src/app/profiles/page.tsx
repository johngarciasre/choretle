"use client";

/**
 * Shared-tablet profile picker, designed to fit on a single 1024x768 landscape
 * tablet screen without scrolling. A parent enrols the tablet once from the
 * household page; after that this screen needs no adult.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { PIN_EMOJI, PIN_LENGTH } from "@/lib/pin-emoji";
import { Avatar, Button, Card, PageLoader } from "@/components/ui";
import { normaliseHouseholdTheme } from "@/components/AuthSessionProvider";

interface Profile {
  id: string;
  name: string;
  avatarUrl: string | null;
}

interface Leaderboard {
  household: { name: string };
  enabled?: boolean;
  members: { user: { id: string; name: string; avatarUrl: string | null }; points: number; streakDays: number }[];
}

export default function ProfilesPage() {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [householdName, setHouseholdName] = useState<string>("");
  const [householdTheme, setHouseholdTheme] = useState("coral");
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [selected, setSelected] = useState<Profile | null>(null);
  const [pin, setPin] = useState<string[]>([]);
  const [maskPin, setMaskPin] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [enrolled, setEnrolled] = useState<boolean | null>(null);

  useEffect(() => {
    fetch("/api/auth/profiles", { credentials: "include" })
      .then(async (res) => {
        if (res.status === 401) {
          setEnrolled(false);
          return null;
        }
        setEnrolled(true);
        return res.json();
      })
      .then((data) => {
        if (!data) return;
        setProfiles(data.profiles ?? []);
        setHouseholdName(data.household?.name ?? "");
        setHouseholdTheme(normaliseHouseholdTheme(data.household?.theme));
      })
      .catch(() => setEnrolled(false));

    fetch("/api/kiosk/leaderboard", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setBoard(data))
      .catch(() => {});
  }, []);

  const tapEmoji = (id: string) => {
    if (busy) return;
    setError(null);
    setPin((current) => {
      if (current.length >= PIN_LENGTH) return current;
      const next = [...current, id];
      if (next.length === PIN_LENGTH) void submit(next);
      return next;
    });
  };

  const backspace = () => {
    if (busy) return;
    setError(null);
    setPin((current) => current.slice(0, -1));
  };

  const submit = async (value: string[]) => {
    if (!selected) return;
    setBusy(true);
    try {
      const res = await fetch("/api/auth/kid", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: selected.id, pin: value }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "That did not work. Try again.");
        setPin([]);
        return;
      }
      window.location.href = "/jobs";
    } finally {
      setBusy(false);
    }
  };

  if (enrolled === null) {
    return (
      <main data-household-theme={householdTheme} className="min-h-screen bg-cream flex items-center justify-center p-6">
        <PageLoader label="Loading profiles..." />
      </main>
    );
  }

  if (enrolled === false) {
    return (
      <main data-household-theme={householdTheme} className="min-h-screen bg-cream flex items-center justify-center p-6">
        <Card variant="playboard" className="max-w-md w-full text-center space-y-4 p-8">
          <h1 className="font-display text-3xl font-bold text-ink">This tablet is not set up yet.</h1>
          <p className="text-ink-muted">
            Ask a grown-up to scan the setup code from Household Settings, or enter a setup code below.
          </p>
          <div className="pt-2 flex flex-col gap-2">
            <Button variant="accent" href="/enroll" className="w-full">
              Enter a setup code
            </Button>
            <Link href="/auth/signin" className="text-sm font-bold text-accent-ink underline py-2">
              Grown-up sign in
            </Link>
          </div>
        </Card>
      </main>
    );
  }

  return (
    <main
      data-household-theme={householdTheme}
      className="min-h-screen bg-cream px-4 py-4 sm:py-6 text-ink"
    >
      <div className="mx-auto max-w-5xl space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-ink-muted">
              {householdName || "Household"}
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink leading-tight">
              {selected ? `Hi, ${selected.name}!` : "Who is here?"}
            </h1>
          </div>
          {selected && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSelected(null);
                setPin([]);
                setError(null);
              }}
            >
              Back
            </Button>
          )}
        </header>

        {!selected ? (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {(profiles ?? []).map((profile) => (
                <button
                  key={profile.id}
                  type="button"
                  onClick={() => {
                    setSelected(profile);
                    setPin([]);
                    setError(null);
                  }}
                  className="ch-play-card rounded-3xl p-5 flex flex-col items-center gap-3 cursor-pointer hover:-translate-y-0.5 transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-accent/40 min-h-[144px]"
                >
                  <Avatar name={profile.name} userId={profile.id} avatarUrl={profile.avatarUrl} size="xl" />
                  <span className="font-display text-xl font-bold text-ink text-center leading-tight">
                    {profile.name}
                  </span>
                </button>
              ))}
              {profiles !== null && profiles.length === 0 ? (
                <p className="col-span-full text-center text-ink-muted py-8">
                  No one here has a picture code yet. A grown-up can set one on the household page.
                </p>
              ) : null}
            </div>

            {board && board.enabled !== false && board.members.length > 0 ? (
              <section className="pt-4" aria-label="Leaderboard">
                <h2 className="font-display text-xl font-bold text-ink mb-3">This week</h2>
                <ol className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {board.members.slice(0, 6).map((member) => (
                    <li
                      key={member.user.id}
                      className="flex items-center justify-between rounded-2xl bg-white border border-ink/10 px-4 py-3 shadow-xs"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Avatar
                          name={member.user.name}
                          userId={member.user.id}
                          avatarUrl={member.user.avatarUrl}
                          size="sm"
                        />
                        <span className="font-bold text-ink truncate">{member.user.name}</span>
                      </span>
                      <span className="flex items-center gap-3 text-sm shrink-0">
                        <span className="text-ink-muted">{member.streakDays}d</span>
                        <span className="font-display text-lg font-bold text-accent-ink">
                          {member.points}
                        </span>
                      </span>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
          </>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Compact left member strip on landscape tablets */}
            <div className="hidden lg:flex lg:col-span-4 flex-col gap-2">
              {(profiles ?? []).map((profile) => {
                const active = profile.id === selected.id;
                return (
                  <button
                    key={profile.id}
                    type="button"
                    onClick={() => {
                      setSelected(profile);
                      setPin([]);
                      setError(null);
                    }}
                    className={`flex items-center gap-3 rounded-2xl p-3 text-left transition cursor-pointer min-h-14 border-2 ${
                      active
                        ? "bg-white border-accent shadow-[0_3px_0_var(--theme-accent-lip)]"
                        : "bg-white/70 border-ink/10 hover:bg-white"
                    }`}
                  >
                    <Avatar name={profile.name} userId={profile.id} avatarUrl={profile.avatarUrl} size="md" />
                    <span className="font-display text-lg font-bold text-ink truncate">
                      {profile.name}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Single-screen 6x6 tactile emoji PIN pad */}
            <Card variant="playboard" className="lg:col-span-8 p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-bold text-ink-muted">
                  Tap your {PIN_LENGTH} pictures
                </p>
                <button
                  type="button"
                  onClick={() => setMaskPin((v) => !v)}
                  className="rounded-xl border-2 border-ink/12 bg-cream px-3 py-1.5 text-xs font-bold text-ink hover:border-grape/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
                >
                  {maskPin ? "Show pictures" : "Hide pictures"}
                </button>
              </div>

              {/* Deliberately NO aria-live here so shared-tablet screen readers never speak the secret PIN aloud */}
              <div
                aria-label="Entered picture code"
                data-filled={pin.length}
                className="flex items-center justify-center gap-3 py-1"
              >
                {Array.from({ length: PIN_LENGTH }).map((_, index) => {
                  const chosen = PIN_EMOJI.find((entry) => entry.id === pin[index]);
                  return (
                    <span
                      key={index}
                      className={`flex size-12 sm:size-14 items-center justify-center rounded-2xl border-2 text-2xl font-bold ${
                        chosen
                          ? "border-accent bg-accent-soft text-accent-ink"
                          : "border-ink/15 bg-cream"
                      }`}
                    >
                      {chosen ? (maskPin ? "●" : chosen.glyph) : ""}
                    </span>
                  );
                })}
              </div>

              <div className="grid grid-cols-6 gap-1.5 sm:gap-2">
                {PIN_EMOJI.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => tapEmoji(entry.id)}
                    disabled={busy}
                    aria-label={entry.label}
                    className="flex h-11 sm:h-12 items-center justify-center rounded-xl border-2 border-ink/12 border-b-4 border-b-ink/20 bg-white text-xl sm:text-2xl shadow-xs transition hover:border-accent active:translate-y-0.5 active:border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape disabled:opacity-50"
                  >
                    <span aria-hidden="true">{entry.glyph}</span>
                  </button>
                ))}
              </div>

              {error ? (
                <p className="text-center text-sm font-bold text-coral-ink bg-coral-soft rounded-xl py-2 px-3" role="alert">
                  {error}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button variant="ghost" size="sm" onClick={backspace} disabled={busy || pin.length === 0} className="min-h-11">
                  Backspace
                </Button>
                <div className="flex gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSelected(null);
                      setPin([]);
                      setError(null);
                    }}
                    className="min-h-11"
                  >
                    Switch person
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setPin([])} disabled={busy || pin.length === 0} className="min-h-11">
                    Clear
                  </Button>
                </div>
              </div>
            </Card>
          </div>
        )}
      </div>
    </main>
  );
}
