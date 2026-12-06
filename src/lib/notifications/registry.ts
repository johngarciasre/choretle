/**
 * Notifications plan §3: the registry of known types.
 *
 * One entry per `NotificationType`: its payload shape/validator, default
 * audience and category. The publisher validates every publish against this
 * table, so adding a type is code-only (plan §2: no DB check constraint).
 */
import type {
  Audience,
  AutoApprovalDigestPayload,
  JobAutoApprovedPayload,
  NotificationType,
} from "./types";

export interface NotificationDefinition {
  /** Groups copy and later channel routing; e.g. "points". */
  category: string;
  /** Used when a producer omits an audience; null = the producer must choose. */
  defaultAudience: Audience | null;
  /** True only for a payload shaped like this type expects. */
  validate(payload: unknown): boolean;
}

const AUTO_APPROVED_REASONS = ["superseded", "slate_inactive", "stale"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `job_auto_approved` payload: the snapshot `markLostJobs()` already has. */
export function isJobAutoApprovedPayload(
  payload: unknown,
): payload is JobAutoApprovedPayload {
  if (!isRecord(payload)) return false;
  return (
    typeof payload.jobId === "string" &&
    payload.jobId.trim() !== "" &&
    typeof payload.jobName === "string" &&
    typeof payload.points === "number" &&
    Number.isFinite(payload.points) &&
    typeof payload.reason === "string" &&
    (AUTO_APPROVED_REASONS as readonly string[]).includes(payload.reason)
  );
}

/** `auto_approval_digest` payload: a positive count on a valid day key. */
export function isAutoApprovalDigestPayload(
  payload: unknown,
): payload is AutoApprovalDigestPayload {
  if (!isRecord(payload)) return false;
  return (
    typeof payload.count === "number" &&
    Number.isInteger(payload.count) &&
    payload.count > 0 &&
    typeof payload.localDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(payload.localDate)
  );
}

export const REGISTRY: Record<NotificationType, NotificationDefinition> = {
  job_auto_approved: {
    category: "points",
    // The P1 worker audience is dynamic (the job's assignee), so there is no
    // safe default; a producer must state it.
    defaultAudience: null,
    validate: isJobAutoApprovedPayload,
  },
  auto_approval_digest: {
    category: "points",
    // P3: the leaders of the household (plan §6/P3).
    defaultAudience: { kind: "role", role: "parent" },
    validate: isAutoApprovalDigestPayload,
  },
};

/**
 * Guard for untrusted input. `Object.hasOwn` (not `in`) so inherited names like
 * `"toString"` or `"constructor"` are rejected, not treated as registered types.
 */
export function isNotificationType(type: string): type is NotificationType {
  return Object.hasOwn(REGISTRY, type);
}

/** The definition for a registered type, or null for anything else. */
export function getNotificationDefinition(
  type: string,
): NotificationDefinition | null {
  return isNotificationType(type) ? REGISTRY[type] : null;
}
