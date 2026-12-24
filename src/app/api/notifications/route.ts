import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { verifyAuth } from "@/lib/auth";
import { error as logError } from "@/lib/logger.server";
import { noCache } from "@/lib/http";
import { renderNotification, type RenderedNotification } from "@/lib/notifications/copy";
import { isNotificationType } from "@/lib/notifications/registry";

/**
 * Notifications plan §5 / N2, N5, N6: the personal inbox.
 *
 * GET renders stored event payloads through `copy.ts` at read time, so copy
 * fixes apply to rows already delivered. Both reads and writes filter
 * `recipient_user_id = auth.userId`; `restricted_board_scope` never widens a
 * notification read, and a picker session has no user and therefore no inbox.
 *
 * There is deliberately no create path (N2): only `publishNotification()`
 * writes notifications.
 */

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
/** Most ids a single mark-read POST may name; each one is a bind parameter. */
const MAX_MARK_READ_IDS = 500;

const FALLBACK: RenderedNotification = {
  title: "Notification",
  body: "",
  href: "/notifications",
};

interface NotificationRow {
  id: string;
  created_at: unknown;
  read_at: unknown;
  type: unknown;
  payload: unknown;
}

/** JSON-safe timestamp: the two drivers may hand back a Date or a string. */
function timestamp(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return null;
}

/**
 * Payload is stored as jsonb; a driver usually parses it, but a raw string is
 * still valid input. Anything else is treated as empty rather than throwing.
 */
function parsePayload(payload: unknown): Record<string, unknown> {
  if (typeof payload === "string") {
    try {
      const parsed = JSON.parse(payload);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {};
}

/**
 * Render one stored row. An unknown type or a copy error must never break the
 * whole inbox: the client gets a generic entry instead.
 */
function renderRow(row: NotificationRow): RenderedNotification {
  const type = String(row.type);
  if (!isNotificationType(type)) return FALLBACK;
  try {
    return renderNotification(type, parsePayload(row.payload));
  } catch {
    return FALLBACK;
  }
}

function limitFrom(searchParams: URLSearchParams): number {
  const parsed = Number.parseInt(searchParams.get("limit") ?? "", 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > MAX_LIMIT) return DEFAULT_LIMIT;
  return parsed;
}

async function GET(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    // N6: a picker is not a person and gets no inbox.
    if (!auth) return noCache(NextResponse.json({ error: "Authentication required" }, { status: 401 }));

    const { searchParams } = new URL(request.url);
    const limit = limitFrom(searchParams);
    const unreadOnly = searchParams.get("unreadOnly") === "true";

    const db = getDb();
    const where = [
      "n.household_id = ?",
      "n.recipient_user_id = ?",
    ];
    const params: unknown[] = [auth.householdId, auth.userId];
    if (unreadOnly) where.push("n.read_at IS NULL");

    const rows = (await db
      .prepare(
        `SELECT n.id, n.created_at, n.read_at, e.type, e.payload
           FROM notifications n
           JOIN notification_events e ON e.id = n.event_id
          WHERE ${where.join(" AND ")}
          ORDER BY n.created_at DESC
          LIMIT ?`,
      )
      .all(...params, limit)) as NotificationRow[];

    const unread = (await db
      .prepare(
        `SELECT count(*)::int AS n
           FROM notifications
          WHERE household_id = ? AND recipient_user_id = ? AND read_at IS NULL`,
      )
      .get(auth.householdId, auth.userId)) as { n: number } | undefined;

    return noCache(
      NextResponse.json({
        notifications: rows.map((row) => {
          const rendered = renderRow(row);
          return {
            id: row.id,
            type: String(row.type),
            title: rendered.title,
            body: rendered.body,
            href: rendered.href,
            createdAt: timestamp(row.created_at),
            readAt: timestamp(row.read_at),
          };
        }),
        unreadCount: unread?.n ?? 0,
      }),
    );
  } catch (err) {
    logError({ err: String(err), stack: (err as Error).stack }, "Notifications GET failed");
    return noCache(NextResponse.json({ error: "Failed to fetch notifications" }, { status: 500 }));
  }
}

async function POST(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return noCache(NextResponse.json({ error: "Authentication required" }, { status: 401 }));

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return noCache(NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }));
    }

    const record = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
    const markAllRead = record.markAllRead === true;
    const ids = Array.isArray(record.ids) ? record.ids : null;
    const validIds =
      ids !== null && ids.length > 0 && ids.every((id): id is string => typeof id === "string");

    if (!markAllRead && !validIds) {
      return noCache(
        NextResponse.json(
          { error: "Provide markAllRead: true or a non-empty array of ids" },
          { status: 400 },
        ),
      );
    }

    // A cap, because every id becomes a bind parameter in one `IN (...)`. The
    // inbox page marks a page at a time, so a real caller is far below this;
    // an oversized body is a bug or an abuse, and `markAllRead` is the honest
    // way to clear everything.
    if (!markAllRead && ids && ids.length > MAX_MARK_READ_IDS) {
      return noCache(
        NextResponse.json(
          { error: `At most ${MAX_MARK_READ_IDS} ids per request; use markAllRead for everything` },
          { status: 400 },
        ),
      );
    }

    // The recipient filter is mandatory (N6): another person's ids match
    // nothing and update 0 rows silently.
    const where = [
      "household_id = ?",
      "recipient_user_id = ?",
      "read_at IS NULL",
    ];
    const params: unknown[] = [new Date().toISOString(), auth.householdId, auth.userId];
    if (!markAllRead && validIds) {
      where.push(`id IN (${ids.map(() => "?").join(", ")})`);
      params.push(...ids);
    }

    const db = getDb();
    const result = await db
      .prepare(`UPDATE notifications SET read_at = ? WHERE ${where.join(" AND ")}`)
      .run(...params);

    return noCache(NextResponse.json({ updated: result.rowCount }));
  } catch (err) {
    logError({ err: String(err), stack: (err as Error).stack }, "Notifications POST failed");
    return noCache(NextResponse.json({ error: "Failed to update notifications" }, { status: 500 }));
  }
}

const GET_impl = withRoute("GET /api/notifications", withTenant(GET));
export { GET_impl as GET };

const POST_impl = withRoute("POST /api/notifications", withTenant(POST));
export { POST_impl as POST };
