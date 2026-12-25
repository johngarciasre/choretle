"use client";

import { Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { STATUS_STYLES, type JobStatus } from "@/lib/statusColor";

/**
 * The five job statuses come from the one D12 map in `@/lib/statusColor`; the
 * rest are tones for things that are not a job status (points, badges, tags).
 * `todo` used to be gray-on-ink and `done` teal here, which disagreed with D12
 * and would have quietly become the second source of truth about status colour.
 */
type Tone =
  | JobStatus
  | "points"
  | "neutral"
  | "warning"
  | "success"
  | "info"
  | "error";

interface BadgeProps extends React.HTMLAttributes<HTMLDivElement> {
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
  neutral: "bg-grape/15 text-grape",
  warning: "bg-amber-500/15 text-amber-800",
  success: "bg-teal text-white",
  info: "bg-blue-500/15 text-blue-700",
  error: "bg-red-600 text-white",
};

export function Badge({ status = "neutral", className, children, ...props }: BadgeProps) {
  return (
    <div
      className={cn(
        "rounded-full font-bold text-xs px-3 py-1 flex items-center gap-1.5",
        badgeStyles[status],
        className
      )}
      {...props}
    >
      {status === "points" && <Star size={12} fill="currentColor" />}
      {children}
    </div>
  );
}

interface TagPillProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  children: React.ReactNode;
}

export function TagPill({ active, className, onClick, children, ...props }: TagPillProps) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "rounded-full px-3 py-1.5 text-sm font-bold transition",
        active
          ? "bg-grape text-white shadow-md shadow-grape/30"
          : "bg-white text-ink border-2 border-ink/10 hover:border-grape/40",
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export default Badge;
