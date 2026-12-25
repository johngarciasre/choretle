"use client";

/**
 * Shared-tablet profile picker, with the kiosk leaderboard behind it so an idle
 * tablet still looks alive. A parent enrols the tablet once from the household
 * page; after that this screen needs no adult.
 */

import { useEffect, useState } from "react";
import { CheckCircle2, Clock, LogOut, X } from "lucide-react";
import { PinKeypad } from "@/components/PinKeypad";
import { consumePickerNotice, type PickerNotice } from "@/lib/picker-notice";
import { PIN_EMOJI, PIN_LENGTH } from "@/lib/pin-emoji";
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
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [selected, setSelected] = useState<Profile | null>(null);
  const [pin, setPin] = useState<string[]>([]);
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

  if (enrolled === false) {
    return (
      <main className="min-h-screen bg-cream flex items-center justify-center p-6">
        <div className="max-w-md text-center">
          <h1 className="font-display text-3xl font-bold text-ink">This tablet is not set up yet.</h1>
          <p className="mt-3 text-ink/70">Ask a grown-up to scan the setup code from the household page.</p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-cream px-4 py-10">
      <div className="mx-auto max-w-3xl">
        <header className="text-center">
          <p className="text-sm uppercase tracking-wide text-ink/50">{householdName || "Household"}</p>
          <h1 className="mt-2 font-display text-4xl font-bold text-ink">
            {selected ? `Hi, ${selected.name}!` : "Who is here?"}
          </h1>
        </header>

        {!selected && notice ? (
          <div
            role="status"
            aria-live="polite"
            className="mt-6 flex items-center justify-between gap-4 rounded-3xl border-2 border-coral/30 bg-coral/10 px-6 py-4 text-ink shadow-sm"
          >
            <div className="flex items-center gap-4">
              <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-coral text-white">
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
                <p className="text-sm text-ink/70">Tap a profile below to sign in.</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss notice"
              className="rounded-xl p-2 text-ink/60 hover:bg-white/60 hover:text-ink"
            >
              <X className="size-5" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {!selected && activeSession ? (
          <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-3xl border-2 border-teal/30 bg-white px-6 py-4 shadow-sm">
            <p className="font-display text-lg font-bold text-ink">
              Signed in as {activeSession.name || "someone"}
            </p>
            <div className="flex items-center gap-3">
              <a
                href="/jobs"
                className="rounded-2xl px-4 py-2.5 text-sm font-bold text-ink/70 hover:bg-ink/5 hover:text-ink"
              >
                Back to chores
              </a>
              <button
                type="button"
                onClick={() => void signOutActive()}
                disabled={signingOutActive}
                className="flex items-center gap-2 rounded-2xl bg-coral px-5 py-2.5 font-display text-base font-bold text-white shadow-sm hover:opacity-90 disabled:opacity-60"
              >
                <LogOut className="size-4" aria-hidden="true" />
                {signingOutActive ? "Signing out…" : "Sign out"}
              </button>
            </div>
          </div>
        ) : null}

        {!selected ? (
          <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-3">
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
                className="rounded-3xl bg-white p-6 shadow-sm hover:shadow-md focus:outline-none focus-visible:ring-4 focus-visible:ring-coral/40"
              >
                {profile.avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={profile.avatarUrl}
                    alt=""
                    className="mx-auto size-20 rounded-full object-cover"
                  />
                ) : (
                  <span className="mx-auto flex size-20 items-center justify-center rounded-full bg-coral/15 font-display text-3xl font-bold text-coral">
                    {profile.name.slice(0, 1)}
                  </span>
                )}
                <span className="mt-3 block font-display text-xl font-bold text-ink">{profile.name}</span>
              </button>
            ))}
            {profiles !== null && profiles.length === 0 ? (
              <p className="col-span-full text-center text-ink/60">
                No one here has a picture code yet. A grown-up can set one on the household page.
              </p>
            ) : null}
          </div>
        ) : (
          <div className="mt-6">
            <div className="flex items-center justify-center gap-3" aria-live="polite">
              {Array.from({ length: PIN_LENGTH }).map((_, index) => {
                const chosen = PIN_EMOJI.find((entry) => entry.id === pin[index]);
                return (
                  <span
                    key={index}
                    className={cn(
                      "flex size-14 items-center justify-center rounded-2xl text-2xl shadow-sm transition",
                      phase === "accepted" ? "bg-teal/10 ring-2 ring-teal" : "bg-white",
                    )}
                  >
                    {chosen ? chosen.glyph : ""}
                  </span>
                );
              })}
            </div>

            <div className="relative mx-auto mt-6 max-w-xs">
              <PinKeypad
                value={pin}
                onSelect={tapEmoji}
                onBackspace={() => {
                  if (phase !== "idle") return;
                  setError(null);
                  setPin((current) => current.slice(0, -1));
                }}
                onClear={() => {
                  if (phase !== "idle") return;
                  setError(null);
                  setPin([]);
                }}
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
                    <CheckCircle2 className="mx-auto size-10 text-teal" aria-hidden="true" />
                    <p className="mt-2 font-display text-2xl font-bold text-ink">
                      Welcome, {selected.name}!
                    </p>
                    <p className="mt-1 text-sm text-ink/70">Opening your chores…</p>
                  </div>
                </div>
              ) : null}
            </div>

            {phase === "checking" ? (
              <p className="mt-4 text-center font-medium text-ink/70" role="status">
                Checking picture code…
              </p>
            ) : null}

            {error ? (
              <p className="mt-4 text-center font-medium text-coral" role="status">
                {error}
              </p>
            ) : null}

            <div className="mt-6 flex justify-center">
              <button
                type="button"
                disabled={phase !== "idle"}
                onClick={() => {
                  setSelected(null);
                  setPin([]);
                  setError(null);
                  setPhase("idle");
                }}
                className="rounded-2xl px-5 py-3 font-medium text-ink/70 hover:text-ink disabled:opacity-40"
              >
                Back
              </button>
            </div>
          </div>
        )}

        {board && board.enabled !== false && board.members.length > 0 ? (
          <section className="mt-12" aria-label="Leaderboard">
            <h2 className="font-display text-xl font-bold text-ink">This week</h2>
            <ol className="mt-3 space-y-2">
              {board.members.slice(0, 5).map((member) => (
                <li
                  key={member.user.id}
                  className="flex items-center justify-between rounded-2xl bg-white px-4 py-3 shadow-sm"
                >
                  <span className="font-medium text-ink">{member.user.name}</span>
                  <span className="flex items-center gap-4 text-sm text-ink/60">
                    <span>{member.streakDays} day streak</span>
                    <span className="font-display text-lg font-bold text-coral">{member.points}</span>
                  </span>
                </li>
              ))}
            </ol>
          </section>
        ) : null}
      </div>
    </main>
  );
}
