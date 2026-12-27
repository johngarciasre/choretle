import { ArrowDown, ArrowUp, GripHorizontal, X } from "lucide-react";
import { Avatar } from "@/components/ui";

export interface RotationAssignment {
  id?: string;
  slateId: string;
  userId: string;
  order: number;
  holdsFor: number;
  isActive: boolean;
}

export interface UserRotation extends RotationAssignment {
  userName: string;
  userAvatarUrl?: string;
  userPointsTotal: number;
  userRole: string;
}

export interface SlateWithRotations {
  id: string;
  name: string;
  description?: string;
  roomLocation?: string;
  frequency: string;
  interval: number;
  assignmentMode?: string;
  schedule?: string | null;
  weekdayPattern?: { fixed: boolean; pattern: Array<{ weekday: number; userId: string }> } | null;
  assignments: UserRotation[];
}

interface AssignmentCardProps {
  assignment: UserRotation;
  showPoints?: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onDragStart: (e: React.DragEvent, userId: string) => void;
  onDragEnd?: () => void;
  onEditInterval: (holdsFor: number) => void;
  onRemove?: () => void;
}

export default function AssignmentCard({
  assignment,
  showPoints = true,
  canMoveUp = false,
  canMoveDown = false,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDragEnd,
  onEditInterval,
  onRemove,
}: AssignmentCardProps) {
  const intervalId = `interval-${assignment.slateId}-${assignment.userId}`;

  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer?.setData("userId", assignment.userId);
        e.dataTransfer?.setData("fromSlateId", assignment.slateId);
        if (assignment.id) e.dataTransfer?.setData("assignmentId", assignment.id);
        onDragStart(e, assignment.userId);
      }}
      onDragEnd={() => onDragEnd?.()}
      className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 bg-white rounded-xl border border-ink/12 p-3 shadow-sm hover:border-grape/40 transition-all cursor-grab active:cursor-grabbing"
    >
      <span className="text-ink-muted cursor-grab active:cursor-grabbing" aria-hidden="true">
        <GripHorizontal size={16} />
      </span>

      <Avatar
        name={assignment.userName || "Member"}
        userId={assignment.userId}
        avatarUrl={assignment.userAvatarUrl}
        size="sm"
        preferEmoji
      />

      <div className="flex-1 min-w-28">
        <p className="font-bold text-ink truncate">{assignment.userName}</p>
        <p className="text-xs text-ink-muted capitalize">
          {assignment.userRole}
          {showPoints ? ` · ${assignment.userPointsTotal} pts` : ""}
        </p>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <label htmlFor={intervalId} className="text-xs text-ink-muted">Holds</label>
        <input
          type="number"
          id={intervalId}
          min={1}
          value={assignment.holdsFor ?? ""}
          onChange={(e) => onEditInterval(Number(e.target.value))}
          className="w-12 text-center text-sm rounded-md border border-ink/20 bg-white focus:border-grape focus:outline-none font-bold text-ink py-1"
        />
        <span className="text-xs text-ink-muted">turns</span>
      </div>

      <span className="font-bold px-2 py-0.5 rounded-full bg-grape-soft text-grape-ink text-xs">
        #{assignment.order}
      </span>

      {(onMoveUp || onMoveDown) && (
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            aria-label="Move up"
            disabled={!canMoveUp}
            onClick={(e) => {
              e.stopPropagation();
              onMoveUp?.();
            }}
            className="size-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:bg-ink/5 hover:text-ink disabled:opacity-30 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
          >
            <ArrowUp size={14} />
          </button>
          <button
            type="button"
            aria-label="Move down"
            disabled={!canMoveDown}
            onClick={(e) => {
              e.stopPropagation();
              onMoveDown?.();
            }}
            className="size-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:bg-ink/5 hover:text-ink disabled:opacity-30 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
          >
            <ArrowDown size={14} />
          </button>
        </div>
      )}

      {onRemove && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="size-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-coral-ink hover:bg-coral-soft transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
          aria-label="Remove assignment"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}
