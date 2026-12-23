"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { normaliseInbox, type NotificationItem } from "@/lib/notifications/inbox";

const POLL_MS = 60_000;

/**
 * The inbox bell (notifications plan §5). Fetching mirrors NavBar's identity
 * fetch — on mount and on pathname change — plus a 60s poll. An initial non-OK
 * response (a picker tablet, signed out) renders nothing at all; a later
 * transient failure keeps the stale count and shows a quiet retry affordance
 * instead of hiding the bell for a minute.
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
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  if (items === null) return null;

  const itemClass = (item: NotificationItem) =>
    cn(
      "block w-full rounded-lg px-3 py-2 text-left transition",
      item.readAt
        ? "hover:bg-ink/5"
        : "bg-grape/10 hover:bg-grape/15",
    );

  const openItem = async (item: NotificationItem) => {
    setOpen(false);
    if (!item.readAt) {
      // Optimistic: the row is read as soon as the person acts on it.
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
        className="relative flex h-9 w-9 items-center justify-center rounded-full bg-white border-2 border-ink/10 text-ink/70 transition hover:border-grape/40 hover:text-grape"
        aria-label="Notifications"
        title="Notifications"
      >
        <Bell className="size-5" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-coral px-1 text-[10px] font-bold text-white">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {loadError && !open && (
        <span className="absolute right-0 top-full z-40 mt-1 whitespace-nowrap rounded bg-white px-2 py-0.5 text-[10px] font-bold text-coral shadow">
          Couldn&apos;t load notifications.
        </span>
      )}

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[340px] rounded-lg border-2 border-ink/10 bg-white shadow-md">
          <div className="flex items-center justify-between border-b-2 border-b-ink/10 px-4 py-3">
            <p className="text-sm font-bold text-ink">Notifications</p>
            {unreadCount > 0 && (
              <span className="rounded-full bg-coral/10 px-2 py-0.5 text-xs font-bold text-coral">
                {unreadCount} new
              </span>
            )}
          </div>
          {loadError && (
            <p className="border-b border-ink/10 px-4 py-2 text-xs font-bold text-coral">
              Couldn&apos;t load notifications. Retrying shortly.
            </p>
          )}

          {items.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-ink/50">
              You&apos;re all caught up.
            </p>
          ) : (
            <div className="max-h-[360px] overflow-y-auto p-2">
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void openItem(item)}
                  className={itemClass(item)}
                >
                  <span className="flex items-start gap-2">
                    {!item.readAt && (
                      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-coral" />
                    )}
                    <span className="min-w-0">
                      <span className="block text-sm font-bold text-ink">{item.title}</span>
                      {item.body && (
                        <span className="mt-0.5 block text-xs text-ink/60 line-clamp-2">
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
            className="block border-t-2 border-t-ink/5 px-4 py-3 text-center text-sm font-bold text-grape transition hover:bg-grape/10"
          >
            View all
          </Link>
        </div>
      )}
    </div>
  );
}

export default NotificationsBell;
