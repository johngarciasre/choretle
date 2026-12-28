"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { normaliseInbox, type NotificationItem } from "@/lib/notifications/inbox";

const POLL_MS = 60_000;

/**
 * The inbox bell (notifications plan §5). An initial non-OK response renders
 * nothing at all; a later transient failure keeps the stale count and shows a
 * quiet retry affordance instead of hiding the bell for a minute.
 */
export function NotificationsBell() {
  const pathname = usePathname();
  const router = useRouter();
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/notifications?limit=5", { credentials: "include" });
      if (!res.ok) {
        setLoadError(true);
        return;
      }
      const data = normaliseInbox(await res.json());
      setLoadError(false);
      setItems(data.notifications);
      setUnreadCount(data.unreadCount);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    setOpen(false);
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [pathname, load]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (items === null) return null;

  const itemClass = (item: NotificationItem) =>
    cn(
      "block w-full rounded-lg px-3 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape",
      item.readAt ? "hover:bg-ink/5" : "bg-accent-soft/60 hover:bg-accent-soft",
    );

  const openItem = async (item: NotificationItem) => {
    setOpen(false);
    if (!item.readAt) {
      setItems((current) =>
        current
          ? current.map((row) =>
              row.id === item.id ? { ...row, readAt: new Date().toISOString() } : row,
            )
          : current,
      );
      setUnreadCount((count) => Math.max(0, count - 1));
      try {
        await fetch("/api/notifications", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: [item.id] }),
        });
      } catch {
        // Navigation still proceeds; the next poll reconciles read state.
      }
    }
    router.push(item.href);
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label="Notifications"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Notifications"
        className="relative flex h-9 w-9 items-center justify-center rounded-full bg-white border border-ink/15 text-ink transition hover:border-grape/50 hover:text-grape-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
      >
        <Bell className="size-4.5" aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-coral px-1 text-xs leading-none font-bold text-white">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {loadError && !open && (
        <span className="absolute right-0 top-full z-40 mt-1 whitespace-nowrap rounded-lg bg-white border border-coral/30 px-2 py-1 text-xs font-bold text-coral-ink shadow-sm">
          Couldn&apos;t load notifications.
        </span>
      )}

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-2 w-[320px] max-w-[calc(100vw-2rem)] rounded-xl border border-ink/15 bg-white shadow-xl"
        >
          <div className="flex items-center justify-between border-b border-ink/10 px-4 py-3">
            <p className="text-sm font-bold text-ink">Notifications</p>
            {unreadCount > 0 && (
              <span className="rounded-full bg-coral-soft px-2 py-0.5 text-xs font-bold text-coral-ink">
                {unreadCount} new
              </span>
            )}
          </div>
          {loadError && (
            <p className="border-b border-ink/10 bg-coral-soft/60 px-4 py-2 text-xs font-bold text-coral-ink">
              Couldn&apos;t load notifications. Retrying shortly.
            </p>
          )}

          {items.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-ink-muted">
              You&apos;re all caught up.
            </p>
          ) : (
            <div className="max-h-[360px] overflow-y-auto p-2 space-y-1">
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void openItem(item)}
                  className={itemClass(item)}
                >
                  <span className="flex items-start gap-2">
                    {!item.readAt && (
                      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-coral" aria-hidden="true" />
                    )}
                    <span className="min-w-0">
                      <span className="block text-sm font-bold text-ink">{item.title}</span>
                      {item.body && (
                        <span className="mt-0.5 block text-xs text-ink-muted line-clamp-2">
                          {item.body}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}

          <Link
            href="/notifications"
            onClick={() => setOpen(false)}
            className="block border-t border-ink/10 px-4 py-3 text-center text-sm font-bold text-accent-ink transition hover:bg-accent-soft/60 rounded-b-xl"
          >
            View all
          </Link>
        </div>
      )}
    </div>
  );
}

export default NotificationsBell;
