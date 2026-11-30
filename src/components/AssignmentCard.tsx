import { GripHorizontal, X } from "lucide-react";
import { getAvatarEmoji } from "@/lib/avatar";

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
  /** `rotate` (one owner per occurrence), `all` (a copy each), `pool` (unassigned). */
  assignmentMode?: string;
  schedule?: string | null;
  /** Forward projection of the weekday pattern, or null when nothing rotates. */
  weekdayPattern?: { fixed: boolean; pattern: Array<{ weekday: number; userId: string }> } | null;
  assignments: UserRotation[];
}

interface AssignmentCardProps {
  assignment: UserRotation;
  onDragStart: (e: React.DragEvent, userId: string) => void;
  onDragEnd?: () => void;
  onEditInterval: (holdsFor: number) => void;
  onRemove?: () => void;
}

export default function AssignmentCard({ assignment, onDragStart, onDragEnd, onEditInterval, onRemove }: AssignmentCardProps) {
  const hasAvatar = !!assignment.userAvatarUrl;
  const emojiFallback = !hasAvatar && assignment.userId ? getAvatarEmoji(assignment.userId) : null;
  const avatarUrl = assignment.userAvatarUrl || "";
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
      className="flex items-center gap-3 bg-white rounded-xl border-2 border-ink/10 p-3 shadow-sm hover:shadow-md hover:border-grape/40 transition-all group cursor-grab active:cursor-grabbing"
    >
      <span className="text-ink/30 cursor-grab active:cursor-grabbing" aria-hidden="true">
        <GripHorizontal size={16} />
      </span>

      {hasAvatar ? (
        <img src={avatarUrl} alt="" className="w-8 h-8 rounded-full object-cover object-top flex-shrink-0" draggable={false} />
      ) : emojiFallback ? (
        <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold ${emojiFallback.bgClass}`}>
          {emojiFallback.emoji}
        </div>
      ) : null}

      <div className="flex-1 min-w-0">
        <p className="font-bold text-ink truncate">{assignment.userName}</p>
        <p className="text-xs text-ink/60 capitalize">{assignment.userRole} &middot; {assignment.userPointsTotal} pts</p>
      </div>

      <div className="flex items-center gap-2 flex-shrink-0">
        <label htmlFor={intervalId} className="text-xs text-ink/60">Holds</label>
        <input
          type="number"
          id={intervalId}
          min={1}
          value={assignment.holdsFor ?? ""}
          onChange={(e) => onEditInterval(Number(e.target.value))}
          className="w-12 text-center text-sm rounded-md border-2 border-ink/10 bg-white focus:ring-grape focus:border-grape font-bold"
        />
        <span className="text-xs text-ink/60">turns</span>
      </div>

      <span className="font-bold px-2 py-0.5 rounded-full bg-grape/15 text-grape text-xs border border-grape/20">
        #{assignment.order}
      </span>

      {onRemove && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="text-ink/30 hover:text-coral transition"
          aria-label="Remove assignment"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}
