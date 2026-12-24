/**
 * D12: status is communicated by colour, not text.
 *
 * green `todo`, orange `doing`, sand `under_review`, coral `done`, gray `lost`
 *
 * This is the only place a status becomes a colour. A surface that hardcodes
 * `bg-teal` for "done" next to this map is how two sources of truth appear, and
 * the one that drifts is always the one nobody is looking at.
 */

export const JOB_STATUSES = ["todo", "doing", "under_review", "done", "lost"] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export interface StatusStyle {
  /** Filled pill, for the `Badge` component. */
  badge: string;
  /** Solid dot, for colour-only counts (the backlog header uses these). */
  dot: string;
  /** Text colour, when the status is written out. */
  text: string;
  /** What the status is called on screen and to a screen reader. */
  label: string;
}

/**
 * The five statuses, in the palette D12 names. Every entry is filled in on
 * purpose: a status with no style would silently fall back to whatever the
 * surface defaults to, which is the bug this map exists to prevent.
 */
export const STATUS_STYLES: Record<JobStatus, StatusStyle> = {
  todo: {
    badge: "bg-emerald-500 text-white",
    dot: "bg-emerald-500",
    text: "text-emerald-600",
    label: "To do",
  },
  doing: {
    badge: "bg-orange-500 text-white",
    dot: "bg-orange-500",
    text: "text-orange-600",
    label: "Doing",
  },
  under_review: {
    badge: "bg-amber-200 text-ink",
    dot: "bg-amber-300",
    text: "text-amber-700",
    label: "Under review",
  },
  done: {
    badge: "bg-coral text-white",
    dot: "bg-coral",
    text: "text-coral",
    label: "Done",
  },
  lost: {
    badge: "bg-ink/10 text-ink/60",
    dot: "bg-ink/30",
    text: "text-ink/50",
    label: "Lost",
  },
};

/** Neutral, for a value the database should never contain. */
const UNKNOWN_STATUS_STYLE: StatusStyle = {
  badge: "bg-ink/10 text-ink/60",
  dot: "bg-ink/30",
  text: "text-ink/50",
  label: "Unknown",
};

export function isJobStatus(value: unknown): value is JobStatus {
  return typeof value === "string" && (JOB_STATUSES as readonly string[]).includes(value);
}

/** The colour a status has, wherever it is needed. */
export function statusStyle(status: string): StatusStyle {
  return isJobStatus(status) ? STATUS_STYLES[status] : UNKNOWN_STATUS_STYLE;
}
