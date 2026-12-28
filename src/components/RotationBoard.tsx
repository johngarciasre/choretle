"use client";

import { useState, useCallback } from "react";
import { Save, Clock, Users, PanelsLeftRight, Lock, Unlock, Hand, X, Loader2, Check } from "lucide-react";
import type { UserRotation, SlateWithRotations, RotationAssignment } from "./AssignmentCard";
import AssignmentCard from "./AssignmentCard";
import { Avatar, Badge, Button, Select } from "@/components/ui";
import { describeWeekdayPattern, type WeekdayPatternEntry } from "@/lib/rotation";
import type { AssignmentMode } from "@/lib/slateMode";

const MODE_LABELS: Record<AssignmentMode, string> = {
  rotate: "One at a time, rotating",
  all: "Everyone gets a copy",
  pool: "First to claim",
};

interface RotationBoardProps {
  householdName: string;
  users: UserRotation[];
  slates: SlateWithRotations[];
  showPoints?: boolean;
  onSave: (assignments: RotationAssignment[], removedIds: string[]) => Promise<void>;
  onSlatesChange: (slates: SlateWithRotations[]) => void;
}

const accentStyles = [
  { over: "border-coral bg-coral-soft/40", badge: "bg-coral-soft text-coral-ink", zone: "text-ink-muted border-coral/50" },
  { over: "border-teal bg-teal-soft/40", badge: "bg-teal-soft text-teal-ink", zone: "text-ink-muted border-teal/50" },
  { over: "border-sunny bg-sunny-soft/40", badge: "bg-sunny-soft text-sunny-ink", zone: "text-ink-muted border-sunny/60" },
  { over: "border-grape bg-grape-soft/40", badge: "bg-grape-soft text-grape-ink", zone: "text-ink-muted border-grape/50" },
  { over: "border-bubblegum bg-bubblegum-soft/40", badge: "bg-bubblegum-soft text-bubblegum-ink", zone: "text-ink-muted border-bubblegum/50" },
] as const;

export default function RotationBoard({
  users,
  slates,
  showPoints = true,
  onSave,
  onSlatesChange,
}: RotationBoardProps) {
  const [draggedUserId, setDraggedUserId] = useState<string | null>(null);
  const [dragOverSlate, setDragOverSlate] = useState<string | null>(null);
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "success" | "error">("idle");

  const adminUsers = users.filter((u) => u.userRole === "admin");
  const parentUsers = users.filter((u) => u.userRole === "parent");
  const helperUsers = users.filter((u) => u.userRole === "helper");
  const childUsers = users.filter((u) => u.userRole === "child");
  const otherUsers = users.filter(
    (u) => !["admin", "parent", "helper", "child"].includes(u.userRole),
  );

  const handleDragStart = useCallback((e: React.DragEvent, userId: string) => {
    e.dataTransfer?.setData("userId", userId);
    setDraggedUserId(userId);
  }, []);

  const assignedUserIds = new Set(
    slates.flatMap((s) => s.assignments.filter((a) => a.isActive !== false).map((a) => a.userId)),
  );

  const renderUser = (user: UserRotation) => (
    <div
      key={user.userId}
      draggable
      onDragStart={(e) => handleDragStart(e, user.userId)}
      onDragEnd={() => setDraggedUserId(null)}
      className="flex items-center gap-3 bg-white rounded-xl shadow-sm p-3 border border-ink/12 cursor-grab active:cursor-grabbing hover:border-grape/50 transition-all"
    >
      <Avatar
        name={user.userName || "Member"}
        userId={user.userId}
        avatarUrl={user.userAvatarUrl}
        size="sm"
        preferEmoji
      />

      <div className="flex-1 min-w-0">
        <p className="font-bold text-ink truncate">{user.userName}</p>
        <p className="text-xs text-ink-muted capitalize">
          {user.userRole}
          {showPoints ? ` · ${user.userPointsTotal} pts` : ""}
        </p>
      </div>

      {assignedUserIds.has(user.userId) && (
        <Badge status="info">Active</Badge>
      )}
    </div>
  );

  const handleDragLeave = useCallback(() => {
    setDragOverSlate(null);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, slateId: string) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    setDragOverSlate(slateId);
  }, []);

  const addUserToSlate = useCallback(
    (slateId: string, userId: string) => {
      if (!userId) return;
      const userData = users.find((u) => u.userId === userId);
      if (!userData) return;
      onSlatesChange(
        slates.map((slate) => {
          if (slate.id !== slateId) return slate;
          if (slate.assignments.some((a) => a.userId === userId)) return slate;
          const nextRow: UserRotation = {
            id: undefined,
            userId,
            slateId,
            order: slate.assignments.length + 1,
            holdsFor: 1,
            isActive: true,
            userName: userData.userName,
            userAvatarUrl: userData.userAvatarUrl,
            userPointsTotal: userData.userPointsTotal,
            userRole: userData.userRole,
          };
          return { ...slate, assignments: [...slate.assignments, nextRow] };
        }),
      );
    },
    [slates, users, onSlatesChange],
  );

  const handleMoveAssignment = useCallback(
    (slateId: string, index: number, delta: -1 | 1) => {
      onSlatesChange(
        slates.map((slate) => {
          if (slate.id !== slateId) return slate;
          const target = index + delta;
          if (target < 0 || target >= slate.assignments.length) return slate;
          const next = [...slate.assignments];
          const [moved] = next.splice(index, 1);
          next.splice(target, 0, moved);
          return { ...slate, assignments: next.map((a, i) => ({ ...a, order: i + 1 })) };
        }),
      );
    },
    [slates, onSlatesChange],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent, targetSlateId: string) => {
      e.preventDefault();
      const userId = e.dataTransfer?.getData("userId");
      if (!userId) return;

      setDraggedUserId(null);
      setDragOverSlate(null);

      const slateToDropOn = slates.find((s) => s.id === targetSlateId);
      if (!slateToDropOn) return;

      const movedId = e.dataTransfer?.getData("assignmentId");
      const fromSlateId = e.dataTransfer?.getData("fromSlateId");
      const moved = movedId
        ? slates.flatMap((s) => s.assignments).find((a) => a.id === movedId)
        : undefined;

      let dropped: string | null = null;

      const newSlates = slates.map((slate) => {
        const remaining = slate.assignments.filter((a) => {
          if (moved) return a.id !== moved.id;
          return !(
            fromSlateId &&
            fromSlateId !== targetSlateId &&
            slate.id === fromSlateId &&
            a.userId === userId
          );
        });

        if (slate.id !== targetSlateId) {
          return { ...slate, assignments: remaining.map((a, i) => ({ ...a, order: i + 1 })) };
        }

        const existingIndex = remaining.findIndex((a) => a.userId === userId);
        if (existingIndex >= 0) {
          const assignments = [...remaining];
          const [existing] = assignments.splice(existingIndex, 1);
          assignments.push(existing);
          return { ...slate, assignments: assignments.map((a, i) => ({ ...a, order: i + 1 })) };
        }

        if (moved) {
          dropped = moved.id ?? null;
          return {
            ...slate,
            assignments: [...remaining, { ...moved, slateId: targetSlateId }].map((a, i) => ({
              ...a,
              order: i + 1,
            })),
          };
        }

        const userData = users.find((u) => u.userId === userId);
        const newUserRotation: UserRotation = {
          id: undefined,
          userId,
          slateId: targetSlateId,
          order: remaining.length + 1,
          holdsFor: 1,
          isActive: true,
          userName: userData?.userName ?? "",
          userAvatarUrl: userData?.userAvatarUrl ?? "",
          userPointsTotal: userData?.userPointsTotal ?? 0,
          userRole: userData?.userRole ?? "child",
        };
        return { ...slate, assignments: [...remaining, newUserRotation].map((a, i) => ({ ...a, order: i + 1 })) };
      });

      if (moved?.id && dropped !== moved.id) {
        setRemovedIds((ids) => [...ids, moved.id as string]);
      }

      onSlatesChange(newSlates);
    },
    [slates, users, onSlatesChange],
  );

  const handleRemoveAssignment = useCallback(
    (assignmentId: string | undefined, userId: string, slateId: string) => {
      if (assignmentId) setRemovedIds((ids) => [...ids, assignmentId]);
      const newSlates = slates.map((slate) => {
        if (slate.id !== slateId) return slate;
        const assignmentsAfterRemove = slate.assignments.filter((a) => a.userId !== userId);
        const reordered = assignmentsAfterRemove.map((a, i) => ({ ...a, order: i + 1 }));
        return { ...slate, assignments: reordered };
      });
      onSlatesChange(newSlates);
    },
    [slates, onSlatesChange],
  );

  const handleEditInterval = useCallback(
    (slateId: string, userId: string, holdsFor: number) => {
      const next = Number.isFinite(holdsFor) && holdsFor >= 1 ? Math.floor(holdsFor) : 1;
      onSlatesChange(
        slates.map((slate) =>
          slate.id !== slateId
            ? slate
            : {
                ...slate,
                assignments: slate.assignments.map((a) =>
                  a.userId === userId ? { ...a, holdsFor: next } : a,
                ),
              },
        ),
      );
    },
    [slates, onSlatesChange],
  );

  const handleSave = async () => {
    setSaving(true);
    setSaveStatus("idle");

    const allAssignments: RotationAssignment[] = slates.flatMap((slate) =>
      slate.assignments.map((assignment) => ({
        id: assignment.id,
        slateId: slate.id,
        userId: assignment.userId,
        order: assignment.order,
        holdsFor: assignment.holdsFor,
        isActive: assignment.isActive,
      })),
    );

    try {
      await onSave(allAssignments, removedIds);
      setRemovedIds([]);
      setSaveStatus("success");
      setTimeout(() => setSaveStatus("idle"), 3000);
    } catch {
      setSaveStatus("error");
      setTimeout(() => setSaveStatus("idle"), 3000);
    } finally {
      setSaving(false);
    }
  };

  const hasAnyAssignments = slates.some((s) => s.assignments.length > 0);
  const canSave = hasAnyAssignments || removedIds.length > 0;

  return (
    <div className="space-y-6">
      {saveStatus === "success" && (
        <div role="status" className="p-3 rounded-xl bg-teal-soft text-teal-ink font-bold text-center border border-teal/40">
          Rotation saved successfully!
        </div>
      )}
      {saveStatus === "error" && (
        <div role="alert" className="p-3 rounded-xl bg-coral-soft text-coral-ink font-bold text-center border border-coral/40">
          Failed to save rotation. Please try again.
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-6">
        {/* Users Column */}
        <div className="space-y-4">
          <h3 className="text-xs font-bold text-ink-muted uppercase tracking-wider flex items-center gap-2">
            <Users size={14} />
            Users
          </h3>

          {adminUsers.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-ink-muted uppercase tracking-wider">Admin</p>
              {adminUsers.map(renderUser)}
            </div>
          )}

          {parentUsers.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-ink-muted uppercase tracking-wider">Parents</p>
              {parentUsers.map(renderUser)}
            </div>
          )}

          {helperUsers.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-ink-muted uppercase tracking-wider">Helpers</p>
              {helperUsers.map(renderUser)}
            </div>
          )}

          {childUsers.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-ink-muted uppercase tracking-wider">Children</p>
              {childUsers.map(renderUser)}
            </div>
          )}

          {otherUsers.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-ink-muted uppercase tracking-wider">Members</p>
              {otherUsers.map(renderUser)}
            </div>
          )}

          {users.length === 0 && (
            <p className="text-sm text-ink-muted italic p-3 text-center">No users to display</p>
          )}
        </div>

        {/* Slates Column */}
        <div className="space-y-4">
          <h3 className="text-xs font-bold text-ink-muted uppercase tracking-wider flex items-center gap-2">
            <PanelsLeftRight size={14} />
            Slates
          </h3>

          <div className="space-y-4">
            {slates.map((slate, slateIndex) => {
              const accent = accentStyles[slateIndex % accentStyles.length];
              const mode: AssignmentMode =
                slate.assignmentMode === "all" || slate.assignmentMode === "pool"
                  ? slate.assignmentMode
                  : "rotate";
              const modeLabel = MODE_LABELS[mode];
              const patternInfo = slate.weekdayPattern ?? null;
              const patternLabel =
                patternInfo && patternInfo.fixed
                  ? describeWeekdayPattern(
                      patternInfo.pattern as WeekdayPatternEntry[],
                      (userId) => slate.assignments.find((a) => a.userId === userId)?.userName ?? "",
                    )
                  : "The weekday pattern varies — people move between days.";
              const unassigned = users.filter(
                (u) => !slate.assignments.some((a) => a.userId === u.userId),
              );

              return (
                <div
                  key={slate.id}
                  onDragOver={(e) => handleDragOver(e, slate.id)}
                  onDrop={(e) => handleDrop(e, slate.id)}
                  onDragLeave={handleDragLeave}
                  className={`bg-white rounded-2xl p-4 border transition-all ${
                    dragOverSlate === slate.id ? accent.over : "border-ink/12 hover:border-grape/40"
                  }`}
                >
                  <div className="flex flex-wrap justify-between items-start gap-2 mb-3">
                    <div>
                      <h4 className="font-display font-bold text-lg text-ink">{slate.name}</h4>
                      {slate.description && (
                        <p className="text-sm text-ink-muted mt-0.5">{slate.description}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {slate.roomLocation && (
                        <Badge status="neutral">{slate.roomLocation}</Badge>
                      )}
                      {patternInfo && (
                        <span
                          className="text-ink-muted"
                          title={patternLabel}
                          aria-label={patternLabel}
                          role="img"
                        >
                          {patternInfo.fixed ? <Lock size={14} /> : <Unlock size={14} />}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 mb-3">
                    <span className={`text-xs px-2.5 py-0.5 rounded-full capitalize font-bold ${accent.badge}`}>
                      {slate.frequency}
                    </span>
                    <span className="text-xs text-ink-muted font-bold">{modeLabel}</span>
                    {mode !== "pool" && (
                      <span className="text-xs flex items-center gap-1 text-ink-muted">
                        <Clock size={12} />
                        Every {slate.interval} day{slate.interval > 1 ? "s" : ""}
                      </span>
                    )}
                  </div>

                  <div className="space-y-2">
                    {mode === "rotate" &&
                      slate.assignments.map((assignment, index) => (
                        <AssignmentCard
                          key={assignment.id ?? `${assignment.userId}-${slate.id}`}
                          assignment={assignment}
                          showPoints={showPoints}
                          canMoveUp={index > 0}
                          canMoveDown={index < slate.assignments.length - 1}
                          onMoveUp={() => handleMoveAssignment(slate.id, index, -1)}
                          onMoveDown={() => handleMoveAssignment(slate.id, index, 1)}
                          onDragStart={handleDragStart}
                          onDragEnd={() => setDraggedUserId(null)}
                          onEditInterval={(holdsFor: number) =>
                            handleEditInterval(slate.id, assignment.userId, holdsFor)
                          }
                          onRemove={() =>
                            handleRemoveAssignment(assignment.id, assignment.userId, slate.id)
                          }
                        />
                      ))}

                    {mode === "all" && slate.assignments.length > 0 && (
                      <>
                        <p className="text-xs text-ink-muted">
                          Everyone below gets their own copy — no turns, no order.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {slate.assignments.map((assignment) => (
                            <span
                              key={assignment.id ?? `${assignment.userId}-${slate.id}`}
                              draggable
                              onDragStart={(e) => handleDragStart(e, assignment.userId)}
                              onDragEnd={() => setDraggedUserId(null)}
                              className="inline-flex items-center gap-2 pl-1.5 pr-1 py-1 rounded-full bg-alabaster border border-ink/15 text-sm font-bold text-ink cursor-grab active:cursor-grabbing"
                            >
                              <Avatar
                                name={assignment.userName || "Member"}
                                userId={assignment.userId}
                                avatarUrl={assignment.userAvatarUrl}
                                size="xs"
                                preferEmoji
                              />
                              {assignment.userName || "Unnamed"}
                              <button
                                type="button"
                                onClick={() =>
                                  handleRemoveAssignment(assignment.id, assignment.userId, slate.id)
                                }
                                aria-label={`Remove ${assignment.userName || "this person"} from ${slate.name}`}
                                className="size-6 rounded-full inline-flex items-center justify-center text-ink-muted hover:text-coral-ink hover:bg-coral-soft transition"
                              >
                                <X size={12} />
                              </button>
                            </span>
                          ))}
                        </div>
                      </>
                    )}

                    {mode === "pool" && (
                      <p className="text-sm text-ink-muted flex items-center gap-2">
                        <Hand size={14} aria-hidden="true" />
                        One unassigned job — whoever claims it keeps it. No rotation to cast.
                      </p>
                    )}

                    {slate.assignments.length === 0 && mode !== "pool" && (
                      <div className={`flex items-center justify-center py-4 text-sm border-2 border-dashed rounded-xl ${accent.zone}`}>
                        Drop or add users here
                      </div>
                    )}

                    {mode !== "pool" && unassigned.length > 0 && (
                      <div className="pt-2">
                        <Select
                          aria-label={`Add person to ${slate.name}`}
                          value=""
                          onChange={(e) => addUserToSlate(slate.id, e.target.value)}
                          className="w-full sm:w-auto py-1.5 text-sm"
                        >
                          <option value="">+ Add person</option>
                          {unassigned.map((u) => (
                            <option key={u.userId} value={u.userId}>
                              {u.userName} ({u.userRole})
                            </option>
                          ))}
                        </Select>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {slates.length === 0 && (
              <p className="text-sm text-ink-muted italic p-3 text-center">No slates to display</p>
            )}

            {/* Drop-to-remove zone (preserves removedIds!) */}
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const userId = e.dataTransfer?.getData("userId");
                if (!userId) return;

                setDraggedUserId(null);
                setDragOverSlate(null);

                const newlyRemoved: string[] = [];
                const newSlates = slates.map((slate) => {
                  for (const a of slate.assignments) {
                    if (a.userId === userId && a.id) newlyRemoved.push(a.id);
                  }
                  const assignmentsAfterRemove = slate.assignments.filter((a) => a.userId !== userId);
                  const reordered = assignmentsAfterRemove.map((a, i) => ({ ...a, order: i + 1 }));
                  return { ...slate, assignments: reordered };
                });
                if (newlyRemoved.length > 0) {
                  setRemovedIds((ids) => [...ids, ...newlyRemoved]);
                }
                onSlatesChange(newSlates);
              }}
              onDragLeave={(e) => e.preventDefault()}
              className={`mt-4 rounded-2xl border-2 border-dashed transition-all ${
                draggedUserId ? "border-coral bg-coral-soft/50" : "border-ink/15"
              }`}
            >
              <p className="text-center text-sm text-ink-muted py-5">
                {draggedUserId ? "Drop here to remove" : "Drag assignments here to remove"}
              </p>
            </div>
          </div>
        </div>
      </div>

      <p className="text-xs text-ink-muted">
        Points adjustments are set per task and person in the slate editor. Changing who is in the
        cast does not delete them.
      </p>

      <div className="flex justify-end pt-2">
        <Button
          variant="accent"
          onClick={handleSave}
          disabled={saving || !canSave}
          icon={
            saving ? (
              <Loader2 size={16} className="animate-spin" />
            ) : saveStatus === "success" ? (
              <Check size={16} />
            ) : (
              <Save size={16} />
            )
          }
        >
          {saving ? "Saving..." : saveStatus === "success" ? "Saved" : "Save Rotations"}
        </Button>
      </div>
    </div>
  );
}
