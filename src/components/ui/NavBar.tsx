"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Star, LogOut, Menu, X, User, Settings } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { error } from "@/lib/logger";
import { setPickerNotice } from "@/lib/picker-notice";
import { NotificationsBell } from "./NotificationsBell";
import { useAuthSession } from "@/components/AuthSessionProvider";

interface NavItem {
  href: string;
  label: string;
  group: "daily" | "configure";
  authorOnly?: boolean;
  approverOnly?: boolean;
  kidOnly?: boolean;
}

const NAV_LINKS: NavItem[] = [
  { href: "/jobs", label: "My Chores", group: "daily" },
  { href: "/my-jobs", label: "Board", group: "daily" },
  { href: "/dashboard", label: "Dashboard", group: "daily" },
  { href: "/seasons", label: "Seasons", group: "daily" },
  { href: "/reviews", label: "Reviews", group: "daily", approverOnly: true },
  { href: "/tasks", label: "Tasks", group: "configure", authorOnly: true },
  { href: "/slates", label: "Slates", group: "configure", authorOnly: true },
  { href: "/rotations", label: "Rotations", group: "configure", authorOnly: true },
  { href: "/reports", label: "Reports", group: "configure", authorOnly: true },
  { href: "/profiles", label: "Switch profile", group: "daily", kidOnly: true },
];

export function NavBar() {
  const pathname = usePathname();
  const { session, loading } = useAuthSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const isAuthPage = pathname === "/auth/signin";
  const user = isAuthPage || !session?.authenticated ? null : session.user ?? null;
  const householdId = user ? session?.householdId || null : null;
  const kind = user ? session?.kind ?? null : null;
  const canAuthor = Boolean(user && session?.canAuthor);
  const canApprove = Boolean(user && session?.canApprove);
  const households = user ? session?.households ?? [] : [];
  const householdName =
    (user ? session?.householdName : null) ||
    households.find((entry) => entry.id === householdId)?.name ||
    null;

  useEffect(() => {
    setMobileOpen(false);
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen && !mobileOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuOpen && menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setMobileOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen, mobileOpen]);

  const isActive = (href: string) => {
    if (pathname === href) return true;
    return Boolean(pathname?.startsWith(href + "/"));
  };

  const switchHousehold = async (id: string) => {
    if (id === householdId) {
      setMenuOpen(false);
      return;
    }
    await fetch("/api/auth/household", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ householdId: id }),
    });
    window.location.reload();
  };

  const isPinSession = kind === "kid" || kind === "tablet_adult";

  const handleSignOut = async () => {
    if (signingOut) return;
    setMenuOpen(false);
    setMobileOpen(false);
    setSigningOut(true);
    const target = isPinSession ? "/profiles" : "/auth/signin";
    if (isPinSession) {
      setPickerNotice({ kind: "signed_out", name: user?.name ?? null });
    }
    try {
      await fetch("/api/auth/signout", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: isPinSession ? "local" : "global" }),
      });
      window.location.href = target;
    } catch (e) {
      error("Sign out failed", { err: e });
      window.location.href = target;
    }
  };

  const initials = user?.name
    ? user.name
        .split(" ")
        .filter(Boolean)
        .map((n) => n[0])
        .join("")
        .toUpperCase()
        .slice(0, 2)
    : (user?.email?.[0]?.toUpperCase() ?? "");

  const navLinks = NAV_LINKS.filter(
    (link) =>
      (!link.authorOnly || canAuthor) &&
      (!link.approverOnly || canApprove) &&
      (!link.kidOnly || isPinSession),
  );
  const dailyLinks = navLinks.filter((l) => l.group === "daily");
  const configureLinks = navLinks.filter((l) => l.group === "configure");
  const logoHref = user ? (canAuthor ? "/dashboard" : "/jobs") : "/";

  const linkClass = (href: string, compact = false) =>
    cn(
      "rounded-full text-sm font-bold transition whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape",
      compact ? "px-3 py-2 text-xs sm:text-sm" : "px-3 py-2",
      isActive(href)
        ? "bg-accent-soft text-accent-ink"
        : "text-ink-muted hover:bg-ink/5 hover:text-ink",
    );

  return (
    <>
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-ink/10">
      <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
        {/* Left: Logo */}
        <Link
          href={logoHref}
          className="flex items-center gap-2 shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent text-accent-fg">
            <Star className="size-4.5 fill-current" aria-hidden="true" />
          </span>
          <span className="font-display text-2xl font-bold text-ink">Choretle</span>
        </Link>

        {/* Right: Navigation + Bell + Profile */}
        <div className="flex items-center gap-2 sm:gap-3">
          {loading ? null : user ? (
            <>
              {isPinSession ? (
                /* Single nav element: bottom dock below lg, inline bar on lg+ */
                <nav
                  aria-label="Primary navigation"
                  className="max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-40 max-lg:flex max-lg:items-center max-lg:justify-around max-lg:bg-white max-lg:border-t-2 max-lg:border-ink/10 max-lg:px-2 max-lg:py-2 max-lg:shadow-[0_-6px_20px_rgba(45,35,78,0.08)] lg:flex lg:items-center lg:gap-1"
                >
                  {navLinks.map(({ href, label }) => (
                    <Link
                      key={href}
                      href={href}
                      aria-current={isActive(href) ? "page" : undefined}
                      className={cn(
                        linkClass(href, true),
                        "max-lg:min-h-11 max-lg:inline-flex max-lg:items-center",
                      )}
                    >
                      {label}
                    </Link>
                  ))}
                </nav>
              ) : (
                <nav aria-label="Primary navigation" className="hidden lg:flex items-center gap-0.5">
                  {dailyLinks.map(({ href, label }) => (
                    <Link
                      key={href}
                      href={href}
                      aria-current={isActive(href) ? "page" : undefined}
                      className={linkClass(href)}
                    >
                      {label}
                    </Link>
                  ))}
                  {configureLinks.length > 0 && (
                    <>
                      <span className="mx-1.5 h-5 w-px bg-ink/15" aria-hidden="true" />
                      {configureLinks.map(({ href, label }) => (
                        <Link
                          key={href}
                          href={href}
                          aria-current={isActive(href) ? "page" : undefined}
                          className={linkClass(href)}
                        >
                          {label}
                        </Link>
                      ))}
                    </>
                  )}
                </nav>
              )}

              <NotificationsBell />

              {!isPinSession && (
                <button
                  type="button"
                  aria-label="Navigation menu"
                  aria-expanded={mobileOpen}
                  onClick={() => {
                    setMobileOpen((v) => !v);
                    setMenuOpen(false);
                  }}
                  className="lg:hidden flex h-9 w-9 items-center justify-center rounded-full border border-ink/15 bg-white text-ink transition hover:border-grape/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
                >
                  {mobileOpen ? <X className="size-4.5" aria-hidden="true" /> : <Menu className="size-4.5" aria-hidden="true" />}
                </button>
              )}

              {/* Profile dropdown: keep accessible name strictly {initials} */}
              <div ref={menuRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen((v) => !v);
                    setMobileOpen(false);
                  }}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  className="flex items-center gap-1 rounded-full bg-white border border-ink/15 p-1 transition hover:border-grape/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
                  title={user.email ?? user.name}
                >
                  <div className="flex h-7 w-7 items-center justify-center rounded-full bg-ink text-xs font-bold text-cream">
                    {initials}
                  </div>
                </button>

                {menuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full mt-2 w-[248px] rounded-xl border border-ink/15 bg-white shadow-xl z-50 overflow-hidden"
                  >
                    <div className="border-b border-ink/10 px-4 py-3">
                      <p className="text-sm font-bold text-ink truncate">{user?.name || user?.email}</p>
                      {householdName && (
                        <p className="text-xs text-ink-muted truncate mt-0.5">{householdName}</p>
                      )}
                    </div>
                    {households.length > 1 && (
                      <div className="border-b border-ink/10 px-2 py-2">
                        <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-ink-muted">
                          Households
                        </p>
                        {households.map((entry) => (
                          <button
                            key={entry.id}
                            type="button"
                            onClick={() => void switchHousehold(entry.id)}
                            className={cn(
                              "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-sm transition",
                              entry.id === householdId
                                ? "bg-accent-soft font-bold text-accent-ink"
                                : "text-ink hover:bg-ink/5",
                            )}
                          >
                            <span className="truncate">{entry.name}</span>
                            <span className="ml-2 shrink-0 text-xs uppercase tracking-wide text-ink-muted">
                              {entry.role}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    <Link
                      href="/profile"
                      onClick={() => setMenuOpen(false)}
                      className="flex w-full items-center gap-2 px-4 py-2.5 text-sm font-bold text-ink transition hover:bg-accent-soft/60 hover:text-accent-ink"
                    >
                      <User className="size-4" aria-hidden="true" />
                      My Profile
                    </Link>
                    {householdId && canAuthor && (
                      <Link
                        href="/household"
                        onClick={() => setMenuOpen(false)}
                        className="flex w-full items-center gap-2 border-t border-ink/5 px-4 py-2.5 text-sm font-bold text-ink transition hover:bg-accent-soft/60 hover:text-accent-ink"
                      >
                        <Settings className="size-4" aria-hidden="true" />
                        Household Settings
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleSignOut()}
                      className="flex w-full items-center gap-2 border-t border-ink/10 px-4 py-2.5 text-sm font-bold text-ink-muted transition hover:bg-ink/5 hover:text-ink"
                    >
                      <LogOut className="size-4" aria-hidden="true" />
                      Sign Out
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <Link
              href="/auth/signin"
              className="rounded-full bg-accent px-4 py-2 text-sm font-bold text-accent-fg transition hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
            >
              Sign In
            </Link>
          )}
        </div>
      </div>
        {/* Adult mobile/tablet navigation drawer (conditionally mounted so links are never duplicated in initial DOM) */}
        {mobileOpen && user && !isPinSession && (
          <div className="lg:hidden border-t border-ink/10 bg-white px-4 py-3 shadow-lg">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {navLinks.map(({ href, label }) => (
                <Link
                  key={href}
                  href={href}
                  aria-current={isActive(href) ? "page" : undefined}
                  onClick={() => setMobileOpen(false)}
                  className={cn(
                    "rounded-xl px-3 py-2.5 text-sm font-bold transition min-h-11 flex items-center",
                    isActive(href)
                      ? "bg-accent-soft text-accent-ink"
                      : "text-ink hover:bg-ink/5",
                  )}
                >
                  {label}
                </Link>
              ))}
            </div>
          </div>
        )}
      </header>
      {signingOut ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/70 p-6 backdrop-blur-sm"
          role="status"
          aria-live="assertive"
        >
          <div className="w-full max-w-sm rounded-3xl bg-cream p-8 text-center shadow-xl">
            <LogOut className="mx-auto size-10 text-coral-ink" aria-hidden="true" />
            <h2 className="mt-3 font-display text-2xl font-bold text-ink">Signing out…</h2>
            <p className="mt-2 text-ink-muted">
              {isPinSession ? "Returning to the profile picker." : "See you next time."}
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}

export default NavBar;
