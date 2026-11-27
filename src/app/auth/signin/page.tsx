"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { Button, Card, FormField, Input, PageShell } from "@/components/ui";
import { info, error as logError } from "@/lib/logger";
import { summarizeAuthResponse } from "./auth-response-summary";

type Mode = "signin" | "signup";

export default function AuthPage() {
  const [mode, setMode] = useState<Mode>(() => {
    if (typeof window !== "undefined") {
      return (localStorage.getItem("choretle_mode") as Mode) || "signin";
    }
    return "signin";
  });
  const [rememberEmail, setRememberEmail] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("choretle_remember_email") === "true";
    }
    return false;
  });
  const [savedEmail] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("choretle_saved_email") || "";
    }
    return "";
  });

  const [email, setEmail] = useState(savedEmail);
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      document.title = mode === "signin" ? "Choretle - Sign In" : "Choretle - Sign Up";
      localStorage.setItem("choretle_mode", mode);
      localStorage.setItem("choretle_remember_email", String(rememberEmail));
      if (rememberEmail && email) {
        localStorage.setItem("choretle_saved_email", email);
      } else if (!rememberEmail) {
        localStorage.removeItem("choretle_saved_email");
      }
    }
  }, [mode, rememberEmail, email]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    info("[AUTH PAGE] Starting auth flow", { mode });
    setError("");
    setNotice("");
    setLoading(true);

    try {
      const endpoint = mode === "signin" ? "/api/auth/signin" : "/api/auth/signup";
      const body: Record<string, string> = { email, password };
      if (mode === "signup") {
        body.name = name;
        if (inviteCode.trim()) body.inviteCode = inviteCode.trim();
      }

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      info({ status: response.status }, "[AUTH PAGE] Response status");
      const data = await response.json();
      info(summarizeAuthResponse(response.status, data), "[AUTH PAGE] Response summary");

      if (response.ok) {
        if (data.requiresEmailConfirmation) {
          setNotice(data.message || "Check your email to confirm your account, then sign in.");
          setMode("signin");
          return;
        }
        const canAuthorFlag =
          typeof data.canAuthor === "boolean" ? data.canAuthor : data.role !== "child";
        const target = !data.householdId
          ? "/household"
          : canAuthorFlag
            ? "/dashboard"
            : "/jobs";
        window.location.href = target;
      } else {
        setError(data.error || `${mode === "signin" ? "Sign in" : "Sign up"} failed`);
      }
    } catch (err) {
      logError({ err }, "[AUTH PAGE] Error");
      setError("An error occurred");
    } finally {
      setLoading(false);
    }
  }

  return (
    <PageShell mode="frontdoor">
      <div className="flex items-center justify-center min-h-[62vh]">
        <Card variant="command" className="w-full max-w-md p-6 sm:p-8 shadow-sm">
          <div className="text-center mb-6">
            <h1 className="font-display text-3xl font-bold text-ink">
              {mode === "signin" ? "Sign In" : "Sign Up"}
            </h1>
            <p className="text-sm text-ink-muted mt-1">
              {mode === "signin"
                ? "Sign in with your adult account to manage your household."
                : "Create an adult account to start or join a household."}
            </p>
          </div>

          {notice && (
            <div
              role="status"
              className="flex items-start gap-2 text-teal-ink bg-teal-soft px-4 py-3 rounded-xl mb-4"
            >
              <CheckCircle2 size={18} className="shrink-0 mt-0.5" aria-hidden="true" />
              <p className="text-sm font-bold">{notice}</p>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 text-coral-ink bg-coral-soft px-4 py-3 rounded-xl mb-4"
            >
              <AlertCircle size={18} className="shrink-0 mt-0.5" aria-hidden="true" />
              <p className="text-sm font-bold">{error}</p>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "signup" && (
              <FormField label="Full name" htmlFor="auth-name">
                <Input
                  id="auth-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  placeholder="Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </FormField>
            )}

            <FormField label="Email address" htmlFor="auth-email">
              <Input
                id="auth-email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </FormField>

            <FormField label="Password" htmlFor="auth-password">
              <Input
                id="auth-password"
                name="password"
                type="password"
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </FormField>

            {mode === "signup" && (
              <FormField
                label="Household invite code (optional)"
                htmlFor="auth-invite"
                helperText="Leave blank to start a new household. Kids under 13 sign in with picture PINs on a shared tablet."
              >
                <Input
                  id="auth-invite"
                  name="inviteCode"
                  type="text"
                  placeholder="Household code (from your parent)"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                />
              </FormField>
            )}

            <label className="flex items-center gap-2 text-sm font-bold text-ink cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberEmail}
                onChange={(e) => setRememberEmail(e.target.checked)}
                className="size-4.5 accent-grape rounded"
              />
              Remember my email
            </label>

            <Button type="submit" variant="accent" size="lg" className="w-full" disabled={loading}>
              {loading ? "Loading..." : mode === "signin" ? "Sign In" : "Sign Up"}
            </Button>
          </form>

          <div className="text-center mt-6 space-y-3">
            <p className="text-ink-muted text-sm">
              {mode === "signin" ? "Don't have an account? " : "Already have an account? "}
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setNotice("");
                  setMode(mode === "signin" ? "signup" : "signin");
                }}
                className="text-grape-ink hover:underline font-bold underline cursor-pointer"
              >
                {mode === "signin" ? "Sign up" : "Sign in"}
              </button>
            </p>
            <div className="border-t border-ink/10 pt-3 text-xs text-ink-muted flex flex-col gap-1.5">
              <span>
                Using a shared household tablet?{" "}
                <Link href="/profiles" className="font-bold text-accent-ink underline">
                  Open Profile Picker
                </Link>
              </span>
              <Link href="/enroll/device" className="font-bold text-ink-muted underline hover:text-ink">
                Enroll a shared tablet
              </Link>
            </div>
          </div>
        </Card>
      </div>
    </PageShell>
  );
}
