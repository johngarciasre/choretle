/**
 * Notifications plan §3 / N5: copy renders at read time from the event payload.
 *
 * Pure strings in a plain `.ts` module (no `@/db`, no logger, no React), so a
 * client component or a node test can import it and a copy fix propagates to
 * every existing notification. Payloads snapshot facts only; the sentences
 * here are the presentation.
 */
import type { NotificationType } from "./types";

export interface RenderedNotification {
  title: string;
  body: string;
  href: string;
}

/** The three causes `markLostJobs()` uses, in kid-friendly words. */
const AUTO_APPROVED_CAUSES: Record<string, string> = {
  superseded: "a newer version of the chore replaced it",
  slate_inactive: "the chore's plan is no longer active",
  stale: "it waited too long to be reviewed",
};

/** "1 point" / "5 points". */
function pointsLabel(points: number): string {
  return `${points} ${points === 1 ? "point" : "points"}`;
}

function stringField(payload: Record<string, unknown>, key: string, fallback: string): string {
  const value = payload[key];
  return typeof value === "string" && value.trim() !== "" ? value : fallback;
}

function renderJobAutoApproved(payload: Record<string, unknown>): RenderedNotification {
  const jobId = stringField(payload, "jobId", "");
  const jobName = stringField(payload, "jobName", "your chore");
  const points = typeof payload.points === "number" && Number.isFinite(payload.points)
    ? payload.points
    : 0;
  const reason = typeof payload.reason === "string" ? payload.reason : "";
  const cause = AUTO_APPROVED_CAUSES[reason] ?? "it was approved automatically";

  return {
    title: "Chore approved!",
    body: `Your chore "${jobName}" was approved because ${cause}. You earned ${pointsLabel(points)}.`,
    href: jobId ? `/jobs/${jobId}` : "/jobs",
  };
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** "2026-12-06" → "Dec 6". Null for anything that is not a real day key. */
function dayLabelFromKey(localDate: unknown): string | null {
  if (typeof localDate !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${MONTHS[month - 1]} ${day}`;
}

function renderAutoApprovalDigest(payload: Record<string, unknown>): RenderedNotification {
  const raw = payload.count;
  const count = typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : 0;
  const noun = count === 1 ? "chore was" : "chores were";
  const pronoun = count === 1 ? "it" : "them";
  const day = dayLabelFromKey(payload.localDate);
  const when = day ? ` on ${day}` : "";

  return {
    title: "Chores auto-approved",
    body: `${count} submitted ${noun} auto-approved${when} because nobody reviewed ${pronoun} in time.`,
    // The leader's household overview; a digest has no single job to link.
    href: "/dashboard",
  };
}

function renderSeasonClosed(payload: Record<string, unknown>): RenderedNotification {
  const seasonNumber =
    typeof payload.seasonNumber === "number" &&
    Number.isInteger(payload.seasonNumber) &&
    payload.seasonNumber > 0
      ? payload.seasonNumber
      : 0;
  const start = dayLabelFromKey(payload.startsOn);
  const end = dayLabelFromKey(payload.endsOn);
  const range =
    start && end
      ? `The season ran from ${start} to ${end}.`
      : "The season has ended.";
  const champion =
    typeof payload.championName === "string" && payload.championName.trim() !== ""
      ? `${payload.championName} took first place.`
      : "No champion this season.";
  const periodId = stringField(payload, "periodId", "");

  return {
    title: `Season ${seasonNumber} has ended`,
    body: `${range} ${champion}`,
    href: periodId ? `/seasons/${periodId}/ceremony` : "/seasons",
  };
}

function renderCouponAwarded(payload: Record<string, unknown>): RenderedNotification {
  const label = stringField(payload, "label", "a coupon");

  return {
    title: "You earned a coupon",
    body: `You received ${label}.`,
    // The holder's coupon wallet lives on their profile.
    href: "/profile",
  };
}

/**
 * Render one notification. Add a case per `NotificationType`; TypeScript keeps
 * the switch exhaustive as the union grows.
 */
export function renderNotification(
  type: NotificationType,
  payload: Record<string, unknown>,
): RenderedNotification {
  switch (type) {
    case "job_auto_approved":
      return renderJobAutoApproved(payload);
    case "auto_approval_digest":
      return renderAutoApprovalDigest(payload);
    case "season_closed":
      return renderSeasonClosed(payload);
    case "coupon_awarded":
      return renderCouponAwarded(payload);
    default: {
      const exhaustive: never = type;
      throw new Error(`renderNotification: unhandled type ${String(exhaustive)}`);
    }
  }
}
