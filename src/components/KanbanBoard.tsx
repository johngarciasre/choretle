"use client";

import { useState, useCallback } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { Star, Clock, CheckCircle2, PlayCircle } from "lucide-react";
import { statusStyle } from "@/lib/statusColor";
import { takeoverBoardMarker } from "@/lib/reviewCopy";
import { shouldShowPointsBadge } from "@/lib/points/display";

interface KanbanJob {
  id: string;
  name: string;
  description: string | null;
  points: number;
  status: "todo" | "doing" | "done" | "under_review";
  due_date: string | null;
  slate_name: string | null;
  verify_required?: number | null;
  /** Requester's name when a takeover is pending; `null` when none. */
  pendingTakeoverBy?: string | null;
}

interface KanbanBoardProps {
  jobs: KanbanJob[];
  onStatusChange?: (jobId: string, newStatus: string) => void;
  /** Points-off dark mode (P4b-iii): hide every numeric points surface. */
  showPoints?: boolean;
}

const COLUMNS: Array<{ key: "todo" | "doing" | "done"; label: string; icon: React.ReactNode }> = [
  { key: "todo", label: "To Do", icon: <Clock size={14} /> },
  { key: "doing", label: "In Progress", icon: <PlayCircle size={14} /> },
  { key: "done", label: "Done", icon: <CheckCircle2 size={14} /> },
];

export default function KanbanBoard({ jobs, onStatusChange, showPoints = true }: KanbanBoardProps) {
  const [draggedJobId, setDraggedJobId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<string | null>(null);

  const grouped: Record<string, KanbanJob[]> = { todo: [], doing: [], done: [] };
  for (const job of jobs) {
    // Submitted chores stay on the board next to "doing" until a parent decides.
    const status = job.status === "under_review" ? "doing" : job.status;
    if (grouped[status]) grouped[status].push(job);
  }

  const handleDragStart = useCallback((jobId: string) => {
    setDraggedJobId(jobId);
  }, []);

  const moveJob = useCallback(async (jobId: string, newStatus: string) => {
    setDraggedJobId(null);
    setDragOverColumn(null);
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
      alert(err instanceof Error ? err.message : "Failed to update job");
    } finally {
      // Refetch either way so the board matches the server after a rejection.
      onStatusChange?.(jobId, newStatus);
    }
  }, [onStatusChange]);

  const totalPoints = jobs.reduce((sum, j) => sum + j.points, 0);

  return (
    <div>
      {/* Summary bar */}
      <div className="flex items-center gap-4 mb-6">
        <span className="text-sm text-ink/60 font-bold">
          {jobs.filter((j) => j.status === "done").length} completed
          {showPoints && totalPoints > 0 ? ` · ${totalPoints} pts available` : ""}
        </span>
      </div>

      {/* Kanban columns */}
      <div className="grid grid-cols-3 gap-4 min-h-[320px]">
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
                if (draggedJobId) moveJob(draggedJobId, col.key);
              }}
              className={`rounded-2xl p-4 space-y-3 transition-all ${
                isDropTarget
                  ? "bg-grape/10 ring-2 ring-grape/40"
                  : "bg-white/60"
              }`}
            >
              {/* Column header */}
              <div className="flex items-center gap-2 mb-2">
                <span className="text-ink/60">{col.icon}</span>
                <h3 className="font-display text-lg font-bold text-ink capitalize">{col.label}</h3>
                <Badge status={col.key} className="ml-auto text-xs px-2 py-0.5">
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
                  onDragStart={() => handleDragStart(job.id)}
                  onMove={(newStatus) => moveJob(job.id, newStatus)}
                />
              ))}

              {/* Empty state */}
              {colJobs.length === 0 && (
                <div className="text-center text-ink/30 text-sm py-8 font-medium">
                  No tasks here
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
  onDragStart: () => void;
  onMove: (newStatus: string) => void;
}

function KanbanCard({ job, columnKey, showPoints, onDragStart, onMove }: KanbanCardProps) {
  // Deliberately no overdue check here. `due_date` is the day's UTC midnight, and
  // the board's rows have already been split on the household's clock by the API,
  // so anything still on the board is *not* past due. Comparing a day key to an
  // instant client-side could only produce a false badge; past-due work lives in
  // the backlog, where it is labelled as context.
  const isOverdue = false;
  // Touch boards cannot drag, so every card also carries its next action.
  const nextAction =
    columnKey === "todo" ? { label: "Start", status: "doing" }
    : columnKey === "doing" && job.status === "under_review" ? null
    : columnKey === "doing" && job.verify_required ? { label: "Submit for review", status: "under_review" }
    : columnKey === "doing" ? { label: "Done", status: "done" }
    : null;

  return (
    <div
      draggable
      onDragStart={() => onDragStart()}
      className={`rounded-xl p-4 cursor-grab active:cursor-grab transition-shadow ${
        columnKey === "todo" ? "bg-white shadow-[0_2px_8px_rgba(0,0,0,0.05)] hover:shadow-md" : ""
      } ${columnKey === "doing" ? "bg-orange-50 ring-1 ring-orange-300" : ""} ${
        columnKey === "done" ? "bg-coral/10 opacity-80" : ""
      }`}
    >
      <div className="flex items-center gap-2 mb-1">
        <Link href={`/jobs/${job.id}`} className="font-bold text-ink text-sm truncate flex-1 hover:underline">
          {job.name}
        </Link>
        {showPoints && shouldShowPointsBadge(job.points) && (
          <Badge status="points" className="text-xs px-2 py-0.5 shrink-0">
            <Star size={8} fill="currentColor" /> {job.points}
          </Badge>
        )}
      </div>

      {isOverdue && (
        <Badge status="error" className="text-xs px-2 py-0.5 mt-1">
          Overdue
        </Badge>
      )}

      {job.slate_name && columnKey !== "done" && (
        <span className="text-xs text-ink/40 block mt-1 truncate">{job.slate_name}</span>
      )}

      {/* A quiet line, no button and no colour: the owner's decision is made on
          the job page, and the board only says somebody asked. */}
      {job.pendingTakeoverBy && columnKey !== "done" && (
        <span className="text-xs text-ink/40 block mt-1 truncate">
          {takeoverBoardMarker(job.pendingTakeoverBy)}
        </span>
      )}

      {job.status === "under_review" && (
        <span className={`block mt-1 text-xs font-bold ${statusStyle("under_review").text}`}>
          {statusStyle("under_review").label}
        </span>
      )}

      {showPoints && columnKey === "done" && shouldShowPointsBadge(job.points) && (
        <div className={`flex items-center gap-1 mt-2 font-bold text-sm ${statusStyle("done").text}`}>
          <CheckCircle2 size={12} /> +{job.points} pts
        </div>
      )}

      {nextAction && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onMove(nextAction.status);
          }}
          className={`mt-3 w-full rounded-lg py-1.5 text-xs font-bold text-white transition ${
            columnKey === "todo" ? "bg-grape hover:bg-grape/80" : "bg-teal hover:bg-teal/80"
          }`}
        >
          {nextAction.label}
        </button>
      )}
    </div>
  );
}
