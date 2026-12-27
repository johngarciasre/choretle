"use client";

/**
 * Reachable from a QR code (`/enroll#<code>`) or manual code entry. The code
 * arrives in the fragment so it never reaches a proxy log, and it is consumed
 * at most once (guarded against React Strict Mode double-mount).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Star, AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { Button, Card, FormField, Input } from "@/components/ui";

function deriveDeviceLabel(ua: string): string {
  if (/iPad/i.test(ua)) return "iPad";
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? "Android Phone" : "Android Tablet";
  if (/CrOS/i.test(ua)) return "Chromebook";
  if (/Macintosh|Mac OS X/i.test(ua)) return "Mac Browser";
  if (/Windows/i.test(ua)) return "Windows Browser";
  if (/Linux/i.test(ua)) return "Linux Browser";
  return "Household Tablet";
}

export default function EnrollPage() {
  const [state, setState] = useState<"idle" | "working" | "done" | "error">("working");
  const [message, setMessage] = useState("Setting up this device.");
  const [manualCode, setManualCode] = useState("");
  const [deviceName, setDeviceName] = useState(() =>
    typeof navigator !== "undefined" ? deriveDeviceLabel(navigator.userAgent) : "Household Tablet",
  );
  const consumedRef = useRef(false);

  const consumeCode = useCallback(async (code: string, label: string) => {
    setState("working");
    setMessage("Setting up this device.");
    try {
      const res = await fetch("/api/auth/enroll/consume", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim(), label: label.trim() || "Household Tablet" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setState("error");
        setMessage(data.error || "That setup link did not work.");
        return;
      }
      setState("done");
      setMessage("This device is ready.");
      window.history.replaceState(null, "", "/enroll");
      window.setTimeout(() => {
        window.location.href = data.kind === "kid" ? "/jobs" : "/profiles";
      }, 800);
    } catch {
      setState("error");
      setMessage("That setup link did not work.");
    }
  }, []);

  useEffect(() => {
    if (consumedRef.current) return;
    const code = window.location.hash.replace(/^#/, "").trim();
    if (!code) {
      setState("idle");
      setMessage("Enter the setup code shown in Household Settings.");
      return;
    }
    consumedRef.current = true;
    void consumeCode(code, deriveDeviceLabel(navigator.userAgent));
  }, [consumeCode]);

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) {
      setState("error");
      setMessage("Please enter a setup code.");
      return;
    }
    await consumeCode(manualCode, deviceName);
  };

  return (
    <main className="min-h-screen bg-cream flex items-center justify-center p-4 sm:p-6">
      <Card variant="playboard" className="w-full max-w-md p-6 sm:p-8 space-y-5">
        <div className="flex flex-col items-center text-center gap-2">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-accent text-accent-fg">
            {state === "working" ? (
              <Loader2 className="size-6 animate-spin" aria-hidden="true" />
            ) : state === "done" ? (
              <CheckCircle2 className="size-6" aria-hidden="true" />
            ) : state === "error" ? (
              <AlertCircle className="size-6" aria-hidden="true" />
            ) : (
              <Star className="size-6 fill-current" aria-hidden="true" />
            )}
          </span>
          <h1 className="font-display text-3xl font-bold text-ink">
            {state === "error"
              ? "Something went wrong."
              : state === "done"
                ? "All set!"
                : state === "idle"
                  ? "Set up this tablet"
                  : "One moment."}
          </h1>
          <p
            role={state === "error" ? "alert" : "status"}
            className={state === "error" ? "text-sm font-bold text-coral-ink" : "text-sm text-ink-muted"}
          >
            {message}
          </p>
        </div>

        {(state === "idle" || state === "error") && (
          <form onSubmit={handleManualSubmit} className="space-y-4">
            <FormField label="Device name" htmlFor="enroll-label" helperText="Helps you recognize this device later in Settings.">
              <Input
                id="enroll-label"
                type="text"
                placeholder="Kitchen iPad"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                maxLength={120}
              />
            </FormField>
            <FormField label="Setup code" htmlFor="enroll-code">
              <Input
                id="enroll-code"
                type="text"
                placeholder="Paste setup code"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                className="font-mono"
              />
            </FormField>
            <Button type="submit" variant="accent" size="lg" className="w-full">
              Set up this device
            </Button>
          </form>
        )}

        {state === "error" && (
          <div className="text-center pt-1">
            <Button variant="ghost" href="/profiles" className="w-full">
              Go to the picker
            </Button>
          </div>
        )}
      </Card>
    </main>
  );
}
