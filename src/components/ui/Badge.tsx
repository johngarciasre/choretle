"use client";

import { Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { STATUS_STYLES, type JobStatus } from "@/lib/statusColor";

/**
 * The five job statuses come from the one D12 map in `@/lib/statusColor`; the
 * rest are tones for things that are not a job status (points, badges, tags).
 */
type Tone =
  | JobStatus
  | "points"
  | "neutral"
  | "warning"
  | "success"
  | "info"
  | "error";

interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  status?: Tone;
  children: React.ReactNode;
}

const badgeStyles: Record<Tone, string> = {
  todo: STATUS_STYLES.todo.badge,
  doing: STATUS_STYLES.doing.badge,
  under_review: STATUS_STYLES.under_review.badge,
  done: STATUS_STYLES.done.badge,
  lost: STATUS_STYLES.lost.badge,
  points: "bg-sunny text-ink",
  neutral: "bg-grape-soft text-grape-ink",
  warning: "bg-amber-500/15 text-amber-900",
  success: "bg-teal text-white",
  info: "bg-teal-soft text-teal-ink",
  error: "bg-coral text-white",
};

export function Badge({ status = "neutral", className, children, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        "rounded-full font-bold text-xs px-3 py-1 inline-flex items-center gap-1.5 whitespace-nowrap",
        badgeStyles[status],
        className,
      )}
      {...props}
    >
      {status === "points" && <Star size={12} fill="currentColor" aria-hidden="true" />}
      {children}
    </span>
  );
}

interface TagPillProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  children: React.ReactNode;
}

export function TagPill({
  active,
  type = "button",
  className,
  onClick,
  children,
  ...props
}: TagPillProps) {
  return (
    <button
      type={type}
      aria-pressed={Boolean(active)}
      onClick={onClick}
      className={cn(
        "rounded-full px-3 py-1.5 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape focus-visible:ring-offset-1",
        active
          ? "bg-grape text-white shadow-sm shadow-grape/25"
          : "bg-white text-ink border-2 border-ink/12 hover:border-grape/45",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export default Badge;
