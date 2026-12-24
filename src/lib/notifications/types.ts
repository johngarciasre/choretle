/**
 * Notifications plan §3: the bus's public shapes.
 *
 * Producers publish facts (a type plus a payload) and an audience. They never
 * name recipients, channels or copy — the publisher resolves recipients at
 * publish time and `copy.ts` renders sentences at read time.
 */

/** Every notification type the bus knows. P0 has exactly one; P3 adds
 *  `auto_approval_digest`. Extend this union and `registry.ts` together. */
export type NotificationType =
  | "job_auto_approved"
  | "auto_approval_digest"
  | "season_closed"
  | "coupon_awarded";

/** Who receives an event. Resolved against current memberships when published. */
export type Audience =
  | { kind: "user"; userId: string }
  | { kind: "role"; role: "parent" | "helper" | "child" }
  | { kind: "household" };

/** What a producer hands to `publishNotification()`. */
export interface PublishInput {
  householdId: string;
  type: NotificationType;
  /** Facts only — display strings, numbers and ids. Never nested/growing data. */
  payload: Record<string, unknown>;
  audience: Audience;
  /** undefined/null = system. Stored for a future leader-compose API. */
  actorUserId?: string | null;
  /** N7: retries with the same key cannot double-publish. Omit = not idempotent. */
  dedupeKey?: string;
  /** Correlation id; defaults to the active request/tick scope. */
  requestId?: string | null;
}

/** The publisher never throws; every failure is reported here. */
export interface PublishResult {
  published: boolean;
  deduped: boolean;
  recipients: number;
  error?: string;
}

/** Payload for `job_auto_approved` (P1 producer: `markLostJobs()`). */
export interface JobAutoApprovedPayload {
  jobId: string;
  jobName: string;
  points: number;
  reason: "superseded" | "slate_inactive" | "stale";
}

/** Payload for `auto_approval_digest` (P3 producer: the tick). */
export interface AutoApprovalDigestPayload {
  count: number;
  /** Household-local day key, `YYYY-MM-DD`. */
  localDate: string;
}

/** Payload for `season_closed` (seasons & awards plan S12). */
export interface SeasonClosedPayload {
  periodId: string;
  seasonNumber: number;
  /** Household-local day key, `YYYY-MM-DD`. */
  startsOn: string;
  /** Household-local inclusive day key, `YYYY-MM-DD`. */
  endsOn: string;
  championName: string | null;
}

/** Payload for `coupon_awarded` (seasons & awards plan S12). */
export interface CouponAwardedPayload {
  couponId: string;
  kind: "unicorn_time" | "leader_appreciation";
  label: string;
}
