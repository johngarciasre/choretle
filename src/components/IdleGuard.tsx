"use client";

/**
 * Shared-tablet idle guard.
 *
 * Only arms for a PIN session. Real interaction keeps the session alive (the
 * server is the authority; this is the courtesy), and after four idle minutes a
 * kid-friendly countdown appears. At five the screen returns to the picker.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { setPickerNotice } from "@/lib/picker-notice";

const IDLE_LIMIT_MS = 5 * 60 * 1000;
const WARNING_AT_MS = 4 * 60 * 1000;
const TOUCH_THROTTLE_MS = 30 * 1000;

export function IdleGuard() {
  const [armed, setArmed] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const lastActivity = useRef(0);
  const lastTouch = useRef(0);
  const signingOutRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me", { credentials: "include" })
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        const pinSession = data?.kind === "kid" || data?.kind === "tablet_adult";
        if (pinSession) lastActivity.current = Date.now();
        setArmed(pinSession);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const recordActivity = useCallback(() => {
    if (signingOutRef.current) return;
    const now = Date.now();
    lastActivity.current = now;
    setSecondsLeft(0);
    if (now - lastTouch.current > TOUCH_THROTTLE_MS) {
      lastTouch.current = now;
      fetch("/api/auth/touch", { method: "POST", credentials: "include" }).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!armed) return;

    const events: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "wheel"];
    for (const event of events) window.addEventListener(event, recordActivity, { passive: true });

    const timer = window.setInterval(() => {
      const idle = Date.now() - lastActivity.current;
      if (idle >= IDLE_LIMIT_MS) {
        window.clearInterval(timer);
        signingOutRef.current = true;
        setSigningOut(true);
        setPickerNotice({ kind: "timeout" });
        fetch("/api/auth/signout", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
          .catch(() => {})
          .finally(() => {
            window.location.href = "/profiles";
          });
        return;
      }
      setSecondsLeft(idle >= WARNING_AT_MS ? Math.ceil((IDLE_LIMIT_MS - idle) / 1000) : 0);
    }, 1000);

    return () => {
      for (const event of events) window.removeEventListener(event, recordActivity);
      window.clearInterval(timer);
    };
  }, [armed, recordActivity]);

  if (!armed || (!signingOut && secondsLeft <= 0)) return null;

  return (
    <div
      onClick={signingOut ? undefined : recordActivity}
      className="fixed inset-0 z-50 bg-ink/70 backdrop-blur-sm flex items-center justify-center p-6"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="idle-title"
    >
      <div className="bg-cream rounded-3xl shadow-xl p-8 max-w-sm w-full text-center">
        {signingOut ? (
          <>
            <h2 id="idle-title" className="font-display text-2xl font-bold text-ink">
              Signing out…
            </h2>
            <p className="mt-2 text-ink-muted">Returning to the profile picker.</p>
          </>
        ) : (
          <>
            <h2 id="idle-title" className="font-display text-2xl font-bold text-ink">
              Still there?
            </h2>
            <p className="mt-2 text-ink-muted">Tap anywhere to stay logged in.</p>
            <p className="mt-4 font-display text-3xl font-bold text-coral-ink" aria-live="polite">
              {secondsLeft}
            </p>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                recordActivity();
              }}
              className="mt-6 w-full min-h-12 rounded-2xl bg-accent px-6 py-3 font-display text-lg font-bold text-accent-fg ch-keycap hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
            >
              Stay logged in
            </button>
          </>
        )}
      </div>
    </div>
  );
}
