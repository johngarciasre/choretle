/**
 * The client-safe inbox contract (notifications plan §5).
 *
 * The route always sends `{ notifications, unreadCount }`, but the UI still
 * normalises an unknown response so a proxy error page or a future shape change
 * degrades to an empty inbox instead of throwing. Deliberately no imports of
 * server modules: both the bell and the page import this.
 */

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string;
  href: string;
  createdAt: string | null;
  readAt: string | null;
}

export interface InboxResponse {
  notifications: NotificationItem[];
  unreadCount: number;
}

/** Normalise an untrusted JSON body into the inbox shape the UI renders. */
export function normaliseInbox(data: unknown): InboxResponse {
  const record =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  return {
    notifications: Array.isArray(record.notifications)
      ? (record.notifications as NotificationItem[])
      : [],
    unreadCount: typeof record.unreadCount === "number" ? record.unreadCount : 0,
  };
}
