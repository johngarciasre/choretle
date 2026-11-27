"use client";

import { useState, useCallback } from "react";
import Link from "next/link";
import { Badge, useToast } from "@/components/ui";
import { Clock, CheckCircle2, PlayCircle } from "lucide-react";
import { statusStyle } from "@/lib/statusColor";
import { takeoverBoardMarker } from "@/lib/reviewCopy";
import { shouldShowPointsBadge } from "@/lib/points/display";
import { canTransition } from "@/lib/jobStatus";

interface KanbanJob {
  id: string;
  name: string;
  description: string | null;
  points: number;
  status: "todo" | "doing" | "done" | "under_review";
  due_date: string | null;
  slate_name: string | null;
  verify_required?: number | null;
  assigned_to?: string | null;
  assignee_name?: string | null;
  /** Requester's name when a takeover is pending; `null` when none. */
  pendingTakeoverBy?: string | null;
}

interface KanbanBoardProps {
  jobs: KanbanJob[];
  onStatusChange?: (jobId: string, newStatus: string) => void;
  /** Points-off dark mode (P4b-iii): hide every numeric points surface. */
  showPoints?: boolean;
  /** When set with `isRestricted`, peer jobs render read-only. */
  currentUserId?: string | null;
  isRestricted?: boolean;
}

const COLUMNS: Array<{ key: "todo" | "doing" | "done"; label: string; icon: React.ReactNode }> = [
  { key: "todo", label: statusStyle("todo").label, icon: <Clock size={14} aria-hidden="true" /> },
  { key: "doing", label: statusStyle("doing").label, icon: <PlayCircle size={14} aria-hidden="true" /> },
  { key: "done", label: statusStyle("done").label, icon: <CheckCircle2 size={14} aria-hidden="true" /> },
];

/** Submitted chores stay on the board next to "doing" until a parent decides. */
export function columnFor(status: string): "todo" | "doing" | "done" {
  return status === "under_review" ? "doing" : (status as "todo" | "doing" | "done");
}

export default function KanbanBoard({
  jobs,
  onStatusChange,
  showPoints = true,
  currentUserId = null,
  isRestricted = false,
}: KanbanBoardProps) {
  const { showToast } = useToast();
  const [draggedJobId, setDraggedJobId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<string | null>(null);

  const isReadOnlyJob = useCallback(
    (job: KanbanJob) =>
      Boolean(isRestricted && currentUserId && job.assigned_to && job.assigned_to !== currentUserId),
    [isRestricted, currentUserId],
  );

  const grouped: Record<string, KanbanJob[]> = { todo: [], doing: [], done: [] };
  for (const job of jobs) {
    const status = columnFor(job.status);
    if (grouped[status]) grouped[status].push(job);
  }

  const handleDragStart = useCallback((jobId: string) => {
    setDraggedJobId(jobId);
  }, []);

  const moveJob = useCallback(
    async (jobId: string, newStatus: string) => {
      setDraggedJobId(null);
      setDragOverColumn(null);
      const job = jobs.find((entry) => entry.id === jobId);
      if (!job) return;
      // Check the shared rules first: dropping on the same column is a no-op
      // (so it cannot withdraw a pending review), and a finished chore is final.
      if (columnFor(job.status) === newStatus) return;
      if (!canTransition(job.status, newStatus)) {
        showToast(
          job.status === "done"
            ? "A finished chore stays finished. Points are already counted."
            : `Cannot move “${job.name}” to ${newStatus} from where it is.`,
          "error",
        );
        return;
      }
      try {
        const res = await fetch(`/api/jobs/${jobId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: newStatus }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || "Failed to update job");
        }
      } catch (err) {
        console.error("Failed to update job status:", err);
        showToast(err instanceof Error ? err.message : "Failed to update job", "error");
      } finally {
        onStatusChange?.(jobId, newStatus);
      }
    },
    [jobs, onStatusChange, showToast],
  );

  const totalPoints = jobs.reduce((sum, j) => sum + j.points, 0);

  return (
    <div>
      {/* Summary bar */}
      <div className="flex items-center gap-4 mb-4">
        <span className="text-sm text-ink-muted font-bold">
          {jobs.filter((j) => j.status === "done").length} completed
          {showPoints && totalPoints > 0 ? ` · ${totalPoints} pts available` : ""}
        </span>
      </div>

      {/* Responsive columns: single column on phones, 3 columns on md+ */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 min-h-[240px]">
        {COLUMNS.map((col) => {
          const colJobs = grouped[col.key];
          const isDropTarget = dragOverColumn === col.key;

          return (
            <div
              key={col.key}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverColumn(col.key);
              }}
              onDragLeave={() => setDragOverColumn(null)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverColumn(null);
                if (!draggedJobId) return;
                const draggedJob = jobs.find((j) => j.id === draggedJobId);
                if (draggedJob && isReadOnlyJob(draggedJob)) return;
                void moveJob(draggedJobId, col.key);
              }}
              className={`rounded-2xl p-3.5 sm:p-4 space-y-3 transition-all border border-ink/10 ${
                isDropTarget ? "bg-accent-soft ring-2 ring-accent/50" : "bg-white/70"
              }`}
            >
              {/* Column header */}
              <div className="flex items-center gap-2 mb-1">
                <span className="text-ink-muted">{col.icon}</span>
                <h3 className="font-display text-lg font-bold text-ink">{col.label}</h3>
                <Badge status={col.key} className="ml-auto px-2.5 py-0.5">
                  {colJobs.length}
                </Badge>
              </div>

              {/* Cards */}
              {colJobs.map((job) => (
                <KanbanCard
                  key={job.id}
                  job={job}
                  columnKey={col.key}
                  showPoints={showPoints}
                  readOnly={isReadOnlyJob(job)}
                  onDragStart={() => handleDragStart(job.id)}
                  onMove={(newStatus) => void moveJob(job.id, newStatus)}
                />
              ))}

              {/* Empty state */}
              {colJobs.length === 0 && (
                <div className="text-center text-ink-muted text-sm py-8 font-medium">
                  No chores here
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface KanbanCardProps {
  job: KanbanJob;
  columnKey: string;
  showPoints: boolean;
  readOnly: boolean;
  onDragStart: () => void;
  onMove: (newStatus: string) => void;
}

function KanbanCard({ job, columnKey, showPoints, readOnly, onDragStart, onMove }: KanbanCardProps) {
  const isReview = job.status === "under_review";
  // "done" is final: points are already awarded, so a finished card cannot leave.
  const draggable = !readOnly && columnKey !== "done";
  const nextAction = readOnly
    ? null
    : columnKey === "todo"
      ? { label: "Start", status: "doing" }
      : columnKey === "doing" && isReview
        ? null
        : columnKey === "doing" && job.verify_required
          ? { label: "Submit for review", status: "under_review" }
          : columnKey === "doing"
            ? { label: "Done", status: "done" }
            : null;
  const backAction = readOnly
    ? null
    : columnKey === "doing" && !isReview
      ? { label: "Move to To do", status: "todo" }
      : null;

  return (
    <div
      draggable={draggable}
      onDragStart={() => {
        if (draggable) onDragStart();
      }}
      className={`rounded-2xl p-4 border-2 transition-shadow ${
        draggable ? "cursor-grab active:cursor-grabbing " : ""
      }${
        isReview
          ? "bg-amber-50 border-amber-300"
          : columnKey === "done"
            ? "bg-coral-soft/45 border-coral/25"
            : columnKey === "doing"
              ? "bg-orange-50/70 border-orange-300"
              : "bg-white border-ink/10 shadow-xs hover:shadow-md"
      }`}
    >
      <div className="flex items-start justify-between gap-2 mb-1.5">
        <Link
          href={`/jobs/${job.id}`}
          className="font-bold text-ink text-sm sm:text-base leading-snug hover:underline min-w-0 flex-1"
        >
          {job.name}
        </Link>
        {showPoints && shouldShowPointsBadge(job.points) && (
          <Badge status="points" className="px-2 py-0.5 shrink-0">
            {job.points}
          </Badge>
        )}
      </div>

      {isReview && (
        <div className="mt-1">
          <Badge status="under_review">{statusStyle("under_review").label}</Badge>
        </div>
      )}

      {job.slate_name && columnKey !== "done" && (
        <span className="text-xs text-ink-muted block mt-1.5 truncate">{job.slate_name}</span>
      )}

      {readOnly && job.assignee_name && (
        <span className="text-xs text-ink-muted block mt-1 truncate">{job.assignee_name}</span>
      )}

      {job.pendingTakeoverBy && columnKey !== "done" && (
        <span className="text-xs text-ink-muted font-semibold block mt-1 truncate">
          {takeoverBoardMarker(job.pendingTakeoverBy)}
        </span>
      )}

      {showPoints && columnKey === "done" && shouldShowPointsBadge(job.points) && (
        <div className={`flex items-center gap-1 mt-2 font-bold text-sm ${statusStyle("done").text}`}>
          <CheckCircle2 size={14} aria-hidden="true" /> +{job.points} pts
        </div>
      )}

      {(backAction || nextAction) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {backAction && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMove(backAction.status);
              }}
              className="min-h-11 px-3 rounded-xl border-2 border-ink/15 bg-white text-xs font-bold text-ink transition hover:border-grape/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
            >
              {backAction.label}
            </button>
          )}
          {nextAction && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMove(nextAction.status);
              }}
              className={`min-h-11 flex-1 px-3 rounded-xl text-xs font-bold text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape ${
                columnKey === "todo"
                  ? "bg-grape hover:brightness-105"
                  : "bg-coral hover:brightness-105"
              }`}
            >
              {nextAction.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
