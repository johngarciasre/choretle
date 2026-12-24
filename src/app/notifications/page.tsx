"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell } from "lucide-react";
import {
  PageShell,
  PageHeader,
  Card,
  EmptyState,
  PageLoader,
  Button,
} from "@/components/ui";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { cn } from "@/lib/utils";
import { formatRelativeTime } from "@/lib/relativeTime";
import { normaliseInbox, type InboxResponse, type NotificationItem } from "@/lib/notifications/inbox";

async function fetchInbox(): Promise<InboxResponse> {
  const res = await fetch("/api/notifications?limit=50", { credentials: "include" });
  if (!res.ok) throw new Error("Failed to fetch notifications");
  return normaliseInbox(await res.json());
}

export default function NotificationsPage() {
  const router = useRouter();
  const authChecked = useAuthRedirect();
  const [data, setData] = useState<InboxResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [marking, setMarking] = useState(false);
  const [markError, setMarkError] = useState(false);

  const load = useCallback(async () => {
    const inbox = await fetchInbox();
    setData(inbox);
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Notifications";
    load()
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [load]);

  const markAllRead = async () => {
    setMarking(true);
    setMarkError(false);
    try {
      const res = await fetch("/api/notifications", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ markAllRead: true }),
      });
      if (!res.ok) throw new Error("Failed to mark notifications read");
      await load();
    } catch {
      setMarkError(true);
    } finally {
      setMarking(false);
    }
  };

  const openItem = async (item: NotificationItem) => {
    if (!item.readAt) {
      // Optimistic, matching NotificationsBell's click behaviour.
      setData((current) =>
        current
          ? {
              notifications: current.notifications.map((row) =>
                row.id === item.id ? { ...row, readAt: new Date().toISOString() } : row,
              ),
              unreadCount: Math.max(0, current.unreadCount - 1),
            }
          : current,
      );
      setMarkError(false);
      try {
        const res = await fetch("/api/notifications", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: [item.id] }),
        });
        if (!res.ok) throw new Error("Failed to mark notification read");
      } catch {
        setMarkError(true);
      }
    }
    router.push(item.href);
  };

  if (!authChecked) return <PageShell><PageLoader label="Checking authentication..." /></PageShell>;
  if (loading) return <PageShell><PageLoader label="Loading notifications..." /></PageShell>;
  if (!data) return <PageShell><PageLoader label="Something went wrong" /></PageShell>;

  const unread = data.unreadCount;
  const notifications = data.notifications;

  return (
    <PageShell>
      <PageHeader
        title="Notifications"
        subtitle={unread > 0 ? `${unread} unread` : "You're all caught up."}
        actions={
          unread > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => void markAllRead()} disabled={marking}>
              {marking ? "Marking..." : "Mark all read"}
            </Button>
          ) : undefined
        }
      />

      {markError && (
        <p className="mb-4 text-sm font-bold text-coral">Could not mark notifications read. Try again.</p>
      )}

      {notifications.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Bell className="size-8" />}
            title="No notifications yet"
            message="When something happens, it will show up here."
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {notifications.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => void openItem(item)}
              className={cn(
                "block w-full rounded-2xl border-2 bg-white p-4 text-left shadow-sm transition hover:shadow-md",
                item.readAt ? "border-ink/5" : "border-grape/30 bg-grape/5",
              )}
            >
              <div className="flex items-start gap-3">
                {!item.readAt && <span className="mt-2 size-2 shrink-0 rounded-full bg-coral" />}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="font-bold text-ink">{item.title}</p>
                    <span className="shrink-0 text-xs text-ink/40">
                      {formatRelativeTime(item.createdAt)}
                    </span>
                  </div>
                  {item.body && <p className="mt-1 text-sm text-ink/60">{item.body}</p>}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </PageShell>
  );
}
