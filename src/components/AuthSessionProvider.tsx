"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { usePathname } from "next/navigation";

export type HouseholdTheme = "coral" | "teal" | "sunny" | "grape" | "bubblegum";

export interface AuthSessionData {
  authenticated: boolean;
  user?: {
    id: string;
    email: string | null;
    name?: string;
    role?: string;
  } | null;
  householdId?: string | null;
  householdName?: string | null;
  householdTheme?: HouseholdTheme | string;
  householdTimezone?: string;
  role?: string;
  membershipId?: string | null;
  kind?: string | null;
  canAuthor?: boolean;
  canApprove?: boolean;
  pointsEnabled?: boolean;
  leaderboardEnabled?: boolean;
  lastWaiveUncompletionPenalty?: number;
  households?: { id: string; name: string; role: string }[];
  picker?: {
    householdId: string;
    householdName: string | null;
    householdTheme?: HouseholdTheme | string;
  } | null;
}

interface AuthSessionContextValue {
  session: AuthSessionData | null;
  loading: boolean;
  refreshSession: () => Promise<AuthSessionData | null>;
}

const VALID_THEMES = new Set<HouseholdTheme>(["coral", "teal", "sunny", "grape", "bubblegum"]);

export function normaliseHouseholdTheme(raw: unknown): HouseholdTheme {
  return typeof raw === "string" && VALID_THEMES.has(raw as HouseholdTheme)
    ? (raw as HouseholdTheme)
    : "coral";
}

const AuthSessionContext = createContext<AuthSessionContextValue | null>(null);

async function fetchAuthMe(): Promise<AuthSessionData | null> {
  try {
    const res = await fetch("/api/auth/me", { credentials: "include" });
    if (!res.ok) return { authenticated: false };
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== "object") return { authenticated: false };
    return data as AuthSessionData;
  } catch {
    return null;
  }
}

export function AuthSessionProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [session, setSession] = useState<AuthSessionData | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSession = useCallback(async () => {
    const data = await fetchAuthMe();
    setSession(data);
    setLoading(false);
    return data;
  }, []);

  useEffect(() => {
    let active = true;
    fetchAuthMe().then((data) => {
      if (!active) return;
      setSession(data);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [pathname]);

  useEffect(() => {
    const theme = normaliseHouseholdTheme(
      session?.householdTheme ?? session?.picker?.householdTheme,
    );
    document.documentElement.setAttribute("data-household-theme", theme);
  }, [session?.householdTheme, session?.picker?.householdTheme]);

  return (
    <AuthSessionContext.Provider value={{ session, loading, refreshSession }}>
      {children}
    </AuthSessionContext.Provider>
  );
}

/**
 * Reads the shared session context when wrapped in `<AuthSessionProvider>`.
 * When rendered standalone (for example in isolated component unit tests),
 * performs a local fetch per mount with zero module-level cache so tests stay
 * isolated across cases.
 */
export function useAuthSession(): AuthSessionContextValue {
  const ctx = useContext(AuthSessionContext);
  const pathname = usePathname();
  const [localSession, setLocalSession] = useState<AuthSessionData | null>(null);
  const [localLoading, setLocalLoading] = useState(ctx === null);

  const localRefresh = useCallback(async () => {
    const data = await fetchAuthMe();
    setLocalSession(data);
    setLocalLoading(false);
    return data;
  }, []);

  useEffect(() => {
    if (ctx !== null) return;
    let active = true;
    setLocalLoading(true);
    fetchAuthMe().then((data) => {
      if (!active) return;
      setLocalSession(data);
      setLocalLoading(false);
    });
    return () => {
      active = false;
    };
  }, [ctx, pathname]);

  if (ctx !== null) return ctx;
  return { session: localSession, loading: localLoading, refreshSession: localRefresh };
}
