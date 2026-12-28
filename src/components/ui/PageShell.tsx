"use client";

import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { NavBar } from "./NavBar";
import { Footer } from "./Footer";
import { normaliseHouseholdTheme, useAuthSession } from "@/components/AuthSessionProvider";

export type SurfaceMode = "playboard" | "command" | "frontdoor";

const COMMAND_PREFIXES = [
  "/dashboard",
  "/reviews",
  "/tasks",
  "/slates",
  "/rotations",
  "/reports",
  "/household",
  "/admin",
];

function inferMode(pathname: string | null): SurfaceMode {
  if (!pathname || pathname === "/" || pathname.startsWith("/auth") || pathname.startsWith("/enroll")) {
    return "frontdoor";
  }
  if (COMMAND_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix + "/"))) {
    return "command";
  }
  return "playboard";
}

interface PageShellProps {
  mode?: SurfaceMode;
  children: React.ReactNode;
}

export function PageShell({ mode, children }: PageShellProps) {
  const pathname = usePathname();
  const { session } = useAuthSession();
  const resolvedMode = mode ?? inferMode(pathname);
  const householdTheme = normaliseHouseholdTheme(
    session?.householdTheme ?? session?.picker?.householdTheme,
  );
  const isPinSession = session?.kind === "kid" || session?.kind === "tablet_adult";

  return (
    <div
      data-household-theme={householdTheme}
      data-surface-mode={resolvedMode}
      className={cn(
        "min-h-screen flex flex-col",
        resolvedMode === "command" ? "bg-alabaster text-ink" : "bg-cream text-ink",
      )}
    >
      <NavBar />
      <main
        className={cn(
          "flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8",
          isPinSession && "pb-24 lg:pb-8",
        )}
      >
        {children}
      </main>
      <Footer />
    </div>
  );
}
