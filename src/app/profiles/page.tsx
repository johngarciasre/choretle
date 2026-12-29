"use client";

/**
 * Shared-tablet profile picker, designed to fit on a single 1024x768 landscape
 * tablet screen without scrolling. A parent enrolls the tablet once from the
 * household page; after that this screen needs no adult.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Clock, LogOut, X } from "lucide-react";
import { PinKeypad } from "@/components/PinKeypad";
import { consumePickerNotice, type PickerNotice } from "@/lib/picker-notice";
import { PIN_EMOJI, PIN_LENGTH } from "@/lib/pin-emoji";
import { Avatar, Button, Card, PageLoader } from "@/components/ui";
import { normaliseHouseholdTheme } from "@/components/AuthSessionProvider";
import { cn } from "@/lib/utils";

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

type PinPhase = "idle" | "checking" | "accepted";

export default function ProfilesPage() {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [householdName, setHouseholdName] = useState<string>("");
  const [householdTheme, setHouseholdTheme] = useState("coral");
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [selected, setSelected] = useState<Profile | null>(null);
  const [pin, setPin] = useState<string[]>([]);
  const [maskPin, setMaskPin] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<PinPhase>("idle");
  const [enrolled, setEnrolled] = useState<boolean | null>(null);
  const [notice, setNotice] = useState<PickerNotice | null>(null);
  const [activeSession, setActiveSession] = useState<{ id: string; name: string } | null>(null);
  const [signingOutActive, setSigningOutActive] = useState(false);

  useEffect(() => {
    const consumed = consumePickerNotice();
    if (consumed) setNotice(consumed);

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

    fetch("/api/auth/me", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (
          data?.authenticated &&
          (data.kind === "kid" || data.kind === "tablet_adult") &&
          data.user?.id
        ) {
          setActiveSession({ id: data.user.id, name: data.user.name || "" });
        }
      })
      .catch(() => {});

    fetch("/api/kiosk/leaderboard", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setBoard(data))
      .catch(() => {});
  }, []);

  const tapEmoji = (id: string) => {
    if (phase !== "idle") return;
    setError(null);
    setPin((current) => {
      if (current.length >= PIN_LENGTH) return current;
      const next = [...current, id];
      if (next.length === PIN_LENGTH) void submit(next);
      return next;
    });
  };

  const backspace = () => {
    if (phase !== "idle") return;
    setError(null);
    setPin((current) => current.slice(0, -1));
  };

  const clearPin = () => {
    if (phase !== "idle") return;
    setError(null);
    setPin([]);
  };

  const submit = async (value: string[]) => {
    if (!selected) return;
    setPhase("checking");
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
        setPhase("idle");
        return;
      }
      // Stay in "accepted" so the keypad remains blurred while navigating.
      setPhase("accepted");
      window.location.href = "/jobs";
    } catch {
      setError("Could not check that picture code. Try again.");
      setPin([]);
      setPhase("idle");
    }
  };

  const signOutActive = async () => {
    if (!activeSession || signingOutActive) return;
    setSigningOutActive(true);
    const name = activeSession.name;
    try {
      await fetch("/api/auth/signout", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "local" }),
      });
    } catch {
      // Fall through so the shared tablet visibly returns to the picker.
    } finally {
      setActiveSession(null);
      setNotice({ kind: "signed_out", name });
      setSigningOutActive(false);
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
              disabled={phase !== "idle"}
              onClick={() => {
                setSelected(null);
                setPin([]);
                setError(null);
                setPhase("idle");
              }}
            >
              Back
            </Button>
          )}
        </header>

        {!selected && notice ? (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-between gap-4 rounded-3xl border-2 border-coral/30 bg-coral-soft px-6 py-4 text-ink shadow-sm"
          >
            <div className="flex items-center gap-4">
              <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent text-accent-fg">
                {notice.kind === "timeout" ? (
                  <Clock className="size-6" aria-hidden="true" />
                ) : (
                  <LogOut className="size-6" aria-hidden="true" />
                )}
              </span>
              <div>
                <p className="font-display text-xl font-bold text-ink">
                  {notice.kind === "timeout"
                    ? "Signed out after inactivity"
                    : notice.name
                      ? `${notice.name} signed out`
                      : "Signed out"}
                </p>
                <p className="text-sm text-ink-muted">Tap a profile below to sign in.</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss notice"
              className="rounded-xl p-2 text-ink-muted hover:bg-white/60 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
            >
              <X className="size-5" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {!selected && activeSession ? (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border-2 border-teal/30 bg-white px-6 py-4 shadow-sm">
            <p className="font-display text-lg font-bold text-ink">
              Signed in as {activeSession.name || "someone"}
            </p>
            <div className="flex items-center gap-3">
              <Link
                href="/jobs"
                className="rounded-2xl px-4 py-2.5 text-sm font-bold text-ink-muted hover:bg-ink/5 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
              >
                Back to chores
              </Link>
              <button
                type="button"
                onClick={() => void signOutActive()}
                disabled={signingOutActive}
                className="flex items-center gap-2 rounded-2xl bg-accent px-5 py-2.5 font-display text-base font-bold text-accent-fg shadow-sm ch-keycap hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape disabled:opacity-60"
              >
                <LogOut className="size-4" aria-hidden="true" />
                {signingOutActive ? "Signing out…" : "Sign out"}
              </button>
            </div>
          </div>
        ) : null}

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
                    setPhase("idle");
                    setNotice(null);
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
                    disabled={phase !== "idle"}
                    onClick={() => {
                      setSelected(profile);
                      setPin([]);
                      setError(null);
                      setPhase("idle");
                      setNotice(null);
                    }}
                    className={cn(
                      "flex items-center gap-3 rounded-2xl p-3 text-left transition cursor-pointer min-h-14 border-2 disabled:opacity-50",
                      active
                        ? "bg-white border-accent shadow-[0_3px_0_var(--theme-accent-lip)]"
                        : "bg-white/70 border-ink/10 hover:bg-white",
                    )}
                  >
                    <Avatar name={profile.name} userId={profile.id} avatarUrl={profile.avatarUrl} size="md" />
                    <span className="font-display text-lg font-bold text-ink truncate">
                      {profile.name}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Single-screen 10-emoji phone keypad */}
            <Card variant="playboard" className="lg:col-span-8 p-4 sm:p-5 space-y-4">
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
                      className={cn(
                        "flex size-12 sm:size-14 items-center justify-center rounded-2xl border-2 text-2xl font-bold transition",
                        phase === "accepted"
                          ? "border-teal bg-teal-soft text-teal-ink ring-2 ring-teal"
                          : chosen
                            ? "border-accent bg-accent-soft text-accent-ink"
                            : "border-ink/15 bg-cream",
                      )}
                    >
                      {chosen ? (maskPin ? "●" : chosen.glyph) : ""}
                    </span>
                  );
                })}
              </div>

              <div className="relative mx-auto max-w-xs">
                <PinKeypad
                  value={pin}
                  onSelect={tapEmoji}
                  onBackspace={backspace}
                  onClear={clearPin}
                  disabled={phase !== "idle"}
                  blurred={phase === "accepted"}
                />

                {phase === "accepted" ? (
                  <div
                    role="status"
                    aria-live="assertive"
                    className="absolute inset-0 flex items-center justify-center p-4"
                  >
                    <div className="w-full rounded-3xl border-2 border-teal/40 bg-cream/95 p-6 text-center shadow-xl">
                      <CheckCircle2 className="mx-auto size-10 text-teal-ink" aria-hidden="true" />
                      <p className="mt-2 font-display text-2xl font-bold text-ink">
                        Welcome, {selected.name}!
                      </p>
                      <p className="mt-1 text-sm text-ink-muted">Opening your chores…</p>
                    </div>
                  </div>
                ) : null}
              </div>

              {phase === "checking" ? (
                <p className="text-center text-sm font-bold text-ink-muted" role="status">
                  Checking picture code…
                </p>
              ) : null}

              {error ? (
                <p className="text-center text-sm font-bold text-coral-ink bg-coral-soft rounded-xl py-2 px-3" role="alert">
                  {error}
                </p>
              ) : null}
            </Card>
          </div>
        )}
      </div>
    </main>
  );
}
