/**
 * Request-id forensics (observability P2, O15/O16).
 *
 * Pure, query-only: no tenant scope, so every statement runs as the table owner
 * (`driver.query` when `currentTenant()` is null). That is deliberate — the
 * admin surface is cross-tenant by design; the route re-verifies the superadmin
 * session itself and is the only caller.
 *
 * The logs carry no ids (O3), so the request id stored on each record row is the
 * only correlation key. This module resolves it both ways:
 *
 *   - request-id → every row that request stamped, with entity/user/household
 *     **names** (names only; never emails, PINs, tokens or payload JSON);
 *   - member → the recent request ids in which that person appears.
 *
 * A `tick:<runId>` id additionally returns the `scheduler_runs` row: the tick
 * inspector the scheduler never had. `runId` is stored `run-<uuid>`; the stamp is
 * `tick:run-<uuid>`.
 */
import { getDb } from "@/db";

export interface NamedRef {
  id: string | null;
  name: string | null;
}

export type RequestTable =
  | "job_history"
  | "points_ledger"
  | "reviews"
  | "notification_events"
  | "notifications";

export interface JobHistoryHit {
  id: string;
  job: NamedRef;
  action: string;
  details: string | null;
  user: NamedRef;
  household: NamedRef;
  at: string;
}

export interface PointsLedgerHit {
  id: string;
  user: NamedRef;
  actor: NamedRef;
  job: NamedRef;
  household: NamedRef;
  kind: string;
  points: number;
  cycle: number;
  at: string;
}

export interface ReviewHit {
  id: string;
  job: NamedRef;
  household: NamedRef;
  reviewer: NamedRef;
  requestedBy: NamedRef;
  kind: string;
  status: string;
  at: string;
}

export interface NotificationEventHit {
  id: string;
  type: string;
  actor: NamedRef;
  household: NamedRef;
  at: string;
}

export interface NotificationHit {
  id: string;
  eventId: string;
  eventType: string | null;
  recipient: NamedRef;
  household: NamedRef;
  readAt: string | null;
  at: string;
}

/** The `scheduler_runs` row a `tick:<runId>` request id points at. */
export interface TickRun {
  runId: string;
  startedAt: string;
  finishedAt: string | null;
  householdsDue: number;
  unitsPlanned: number;
  unitsDone: number;
  unitsFailed: number;
  jobsCreated: number;
  jobsLost: number;
  jobsAutoDone: number;
  error: string | null;
}

export interface RequestForensics {
  requestId: string;
  tick: TickRun | null;
  jobHistory: JobHistoryHit[];
  pointsLedger: PointsLedgerHit[];
  reviews: ReviewHit[];
  notificationEvents: NotificationEventHit[];
  notifications: NotificationHit[];
}

export interface UserRequestRow {
  requestId: string;
  table: RequestTable;
  at: string;
  summary: string;
}

export interface UserForensics {
  userId: string;
  requests: UserRequestRow[];
}

/** Timestamps arrive as ISO strings from `pg` and as `Date` from PGlite. */
function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return value == null ? "" : String(value);
}

function isoOrNull(value: unknown): string | null {
  if (value == null) return null;
  return iso(value);
}

function number(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function ref(id: unknown, name: unknown): NamedRef {
  return { id: id == null ? null : String(id), name: name == null ? null : String(name) };
}

const JOB_HISTORY_SQL = `
  SELECT jh.id, jh.job_id, j.name AS job_name, jh.action, jh.details,
         jh.user_id, u.name AS user_name,
         l.household_id, h.name AS household_name,
         jh.created_at
    FROM job_history jh
    LEFT JOIN jobs j       ON j.id = jh.job_id
    LEFT JOIN lists l      ON l.id = j.list_id
    LEFT JOIN households h ON h.id = l.household_id
    LEFT JOIN users u      ON u.id = jh.user_id
   WHERE jh.request_id = ?
   ORDER BY jh.created_at ASC`;

const POINTS_LEDGER_SQL = `
  SELECT pl.id, pl.user_id, u.name AS user_name,
         pl.actor_id, a.name AS actor_name,
         pl.job_id, j.name AS job_name,
         pl.household_id, h.name AS household_name,
         pl.kind, pl.points, pl.cycle, pl.created_at
    FROM points_ledger pl
    LEFT JOIN users u      ON u.id = pl.user_id
    LEFT JOIN users a      ON a.id = pl.actor_id
    LEFT JOIN jobs j       ON j.id = pl.job_id
    LEFT JOIN households h ON h.id = pl.household_id
   WHERE pl.request_id = ?
   ORDER BY pl.created_at ASC`;

const REVIEWS_SQL = `
  SELECT r.id, r.job_id, j.name AS job_name,
         r.household_id, h.name AS household_name,
         r.reviewer_id, rv.name AS reviewer_name,
         r.requested_by, rb.name AS requested_by_name,
         r.kind, r.status, r.created_at
    FROM reviews r
    LEFT JOIN jobs j       ON j.id = r.job_id
    LEFT JOIN households h ON h.id = r.household_id
    LEFT JOIN users rv     ON rv.id = r.reviewer_id
    LEFT JOIN users rb     ON rb.id = r.requested_by
   WHERE r.request_id = ?
   ORDER BY r.created_at ASC`;

const NOTIFICATION_EVENTS_SQL = `
  SELECT ne.id, ne.type,
         ne.actor_user_id, u.name AS actor_name,
         ne.household_id, h.name AS household_name,
         ne.created_at
    FROM notification_events ne
    LEFT JOIN users u      ON u.id = ne.actor_user_id
    LEFT JOIN households h ON h.id = ne.household_id
   WHERE ne.request_id = ?
   ORDER BY ne.created_at ASC`;

const NOTIFICATIONS_SQL = `
  SELECT n.id, n.event_id, ne.type AS event_type,
         n.recipient_user_id, u.name AS recipient_name,
         n.household_id, h.name AS household_name,
         n.read_at, n.created_at
    FROM notifications n
    LEFT JOIN users u              ON u.id = n.recipient_user_id
    LEFT JOIN households h         ON h.id = n.household_id
    LEFT JOIN notification_events ne ON ne.id = n.event_id
   WHERE n.request_id = ?
   ORDER BY n.created_at ASC`;

const TICK_SQL = `
  SELECT id, started_at, finished_at, households_due, units_planned,
         units_done, units_failed, jobs_created, jobs_lost, jobs_auto_done, error
    FROM scheduler_runs
   WHERE id = ?`;

async function lookupTick(runId: string): Promise<TickRun | null> {
  const row = (await getDb().prepare(TICK_SQL).get(runId)) as Record<string, any> | undefined;
  if (!row) return null;
  return {
    runId: String(row.id),
    startedAt: iso(row.started_at),
    finishedAt: isoOrNull(row.finished_at),
    householdsDue: number(row.households_due),
    unitsPlanned: number(row.units_planned),
    unitsDone: number(row.units_done),
    unitsFailed: number(row.units_failed),
    jobsCreated: number(row.jobs_created),
    jobsLost: number(row.jobs_lost),
    jobsAutoDone: number(row.jobs_auto_done),
    error: row.error == null ? null : String(row.error),
  };
}

/**
 * Every row stamped by one request id, across the five record tables. A
 * `tick:<runId>` id also resolves the `scheduler_runs` run it names.
 */
export async function lookupByRequestId(requestId: string): Promise<RequestForensics> {
  const db = getDb();

  const [jobHistory, pointsLedger, reviews, notificationEvents, notifications] =
    await Promise.all([
      db.prepare(JOB_HISTORY_SQL).all(requestId),
      db.prepare(POINTS_LEDGER_SQL).all(requestId),
      db.prepare(REVIEWS_SQL).all(requestId),
      db.prepare(NOTIFICATION_EVENTS_SQL).all(requestId),
      db.prepare(NOTIFICATIONS_SQL).all(requestId),
    ]);

  const tick = requestId.startsWith("tick:")
    ? await lookupTick(requestId.slice("tick:".length))
    : null;

  return {
    requestId,
    tick,
    jobHistory: (jobHistory as Record<string, any>[]).map((row) => ({
      id: String(row.id),
      job: ref(row.job_id, row.job_name),
      action: String(row.action),
      details: row.details == null ? null : String(row.details),
      user: ref(row.user_id, row.user_name),
      household: ref(row.household_id, row.household_name),
      at: iso(row.created_at),
    })),
    pointsLedger: (pointsLedger as Record<string, any>[]).map((row) => ({
      id: String(row.id),
      user: ref(row.user_id, row.user_name),
      actor: ref(row.actor_id, row.actor_name),
      job: ref(row.job_id, row.job_name),
      household: ref(row.household_id, row.household_name),
      kind: String(row.kind),
      points: number(row.points),
      cycle: number(row.cycle),
      at: iso(row.created_at),
    })),
    reviews: (reviews as Record<string, any>[]).map((row) => ({
      id: String(row.id),
      job: ref(row.job_id, row.job_name),
      household: ref(row.household_id, row.household_name),
      reviewer: ref(row.reviewer_id, row.reviewer_name),
      requestedBy: ref(row.requested_by, row.requested_by_name),
      kind: String(row.kind),
      status: String(row.status),
      at: iso(row.created_at),
    })),
    notificationEvents: (notificationEvents as Record<string, any>[]).map((row) => ({
      id: String(row.id),
      type: String(row.type),
      actor: ref(row.actor_user_id, row.actor_name),
      household: ref(row.household_id, row.household_name),
      at: iso(row.created_at),
    })),
    notifications: (notifications as Record<string, any>[]).map((row) => ({
      id: String(row.id),
      eventId: String(row.event_id),
      eventType: row.event_type == null ? null : String(row.event_type),
      recipient: ref(row.recipient_user_id, row.recipient_name),
      household: ref(row.household_id, row.household_name),
      readAt: isoOrNull(row.read_at),
      at: iso(row.created_at),
    })),
  };
}

const MAX_USER_REQUESTS = 50;
const SCAN_LIMIT = 200;

/** One `(requestId, table, at, summary)` per request the member appears in. */
export async function lookupByUser(userId: string): Promise<UserForensics> {
  const db = getDb();

  const [history, ledger, reviews, events, inbox] = await Promise.all([
    db
      .prepare(
        `SELECT jh.request_id, jh.created_at, jh.action, j.name AS job_name
           FROM job_history jh
           LEFT JOIN jobs j ON j.id = jh.job_id
          WHERE jh.user_id = ? AND jh.request_id IS NOT NULL
          ORDER BY jh.created_at DESC
          LIMIT ?`,
      )
      .all(userId, SCAN_LIMIT),
    db
      .prepare(
        `SELECT pl.request_id, pl.created_at, pl.kind, pl.points, j.name AS job_name
           FROM points_ledger pl
           LEFT JOIN jobs j ON j.id = pl.job_id
          WHERE pl.user_id = ? AND pl.request_id IS NOT NULL
          ORDER BY pl.created_at DESC
          LIMIT ?`,
      )
      .all(userId, SCAN_LIMIT),
    db
      .prepare(
        `SELECT r.request_id, r.created_at, r.kind, r.status, j.name AS job_name
           FROM reviews r
           LEFT JOIN jobs j ON j.id = r.job_id
          WHERE (r.reviewer_id = ? OR r.requested_by = ?) AND r.request_id IS NOT NULL
          ORDER BY r.created_at DESC
          LIMIT ?`,
      )
      .all(userId, userId, SCAN_LIMIT),
    db
      .prepare(
        `SELECT request_id, created_at, type
           FROM notification_events
          WHERE actor_user_id = ? AND request_id IS NOT NULL
          ORDER BY created_at DESC
          LIMIT ?`,
      )
      .all(userId, SCAN_LIMIT),
    db
      .prepare(
        `SELECT n.request_id, n.created_at, ne.type AS event_type
           FROM notifications n
           LEFT JOIN notification_events ne ON ne.id = n.event_id
          WHERE n.recipient_user_id = ? AND n.request_id IS NOT NULL
          ORDER BY n.created_at DESC
          LIMIT ?`,
      )
      .all(userId, SCAN_LIMIT),
  ]);

  const rows: UserRequestRow[] = [];

  for (const row of history as Record<string, any>[]) {
    rows.push({
      requestId: String(row.request_id),
      table: "job_history",
      at: iso(row.created_at),
      summary: row.job_name ? `${row.action}: ${row.job_name}` : String(row.action),
    });
  }
  for (const row of ledger as Record<string, any>[]) {
    const amount = number(row.points);
    const points = `${amount >= 0 ? "+" : ""}${amount} pts`;
    rows.push({
      requestId: String(row.request_id),
      table: "points_ledger",
      at: iso(row.created_at),
      summary: row.job_name ? `${row.kind} ${points} · ${row.job_name}` : `${row.kind} ${points}`,
    });
  }
  for (const row of reviews as Record<string, any>[]) {
    rows.push({
      requestId: String(row.request_id),
      table: "reviews",
      at: iso(row.created_at),
      summary: row.job_name
        ? `${row.kind} review (${row.status}) · ${row.job_name}`
        : `${row.kind} review (${row.status})`,
    });
  }
  for (const row of events as Record<string, any>[]) {
    rows.push({
      requestId: String(row.request_id),
      table: "notification_events",
      at: iso(row.created_at),
      summary: String(row.type),
    });
  }
  for (const row of inbox as Record<string, any>[]) {
    rows.push({
      requestId: String(row.request_id),
      table: "notifications",
      at: iso(row.created_at),
      summary: row.event_type == null ? "notification" : String(row.event_type),
    });
  }

  // Newest first; one row per request id (a request that stamped several tables
  // is reported once, by its newest activity).
  rows.sort((a, b) => b.at.localeCompare(a.at));
  const seen = new Set<string>();
  const requests: UserRequestRow[] = [];
  for (const row of rows) {
    if (seen.has(row.requestId)) continue;
    seen.add(row.requestId);
    requests.push(row);
    if (requests.length >= MAX_USER_REQUESTS) break;
  }

  return { userId, requests };
}
