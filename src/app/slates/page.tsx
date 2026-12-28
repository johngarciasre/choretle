"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import {
  PageShell,
  PageHeader,
  EmptyState,
  PageLoader,
  Card,
  Badge,
  TagPill,
  Button,
  Input,
  FormField,
  Modal,
  ConfirmDialog,
  useToast,
} from "@/components/ui";
import { ScheduleEditor } from "@/components/ScheduleEditor";
import { Trash2, Plus, AlertTriangle, ListChecks, Settings, ChevronDown } from "lucide-react";
import { error } from "@/lib/logger";
import { formatPoints, isNoPoints, shouldShowPointsBadge } from "@/lib/points/display";
import { ASSIGNMENT_MODES, normaliseAssignmentMode, type AssignmentMode } from "@/lib/slateMode";
import type { SlateTaskConflict } from "@/lib/slateConflicts";
import type { ReconcileSummary } from "@/lib/reconcile";
import type { Schedule } from "@/lib/schedule";
import { scheduleLabel } from "@/lib/schedule";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";

interface Task {
  id: string;
  name: string;
  description: string;
  points: number | null;
  tagIds?: string[];
}

interface SlateTaskInfo {
  slateTaskId: string;
  points: number | null;
}

interface CastMember {
  userId: string;
  userName: string;
}

interface Tag {
  id: string;
  name: string;
  color?: string;
}

interface Slate {
  id: string;
  name: string;
  description?: string;
  roomLocation?: string;
  frequency: string;
  interval: number;
  schedule?: string | null;
  isActive: boolean;
  assignmentMode?: AssignmentMode;
  taskCount?: number;
}

function parseSchedule(raw?: string | null): Schedule | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Schedule;
  } catch {
    return null;
  }
}

function TaskPoints({
  points,
  showPoints,
  className,
}: {
  points: number | null;
  showPoints: boolean;
  className?: string;
}) {
  if (!showPoints) return null;
  if (isNoPoints(points)) {
    return <span className={`text-xs text-ink-muted ${className ?? ""}`}>{formatPoints(points)}</span>;
  }
  if (!shouldShowPointsBadge(points)) return null;
  return (
    <Badge status="points" className={className}>
      {formatPoints(points)}
    </Badge>
  );
}

export default function SlatesPage() {
  const authChecked = useAuthRedirect();
  const { showToast } = useToast();
  const [slates, setSlates] = useState<Slate[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [householdId, setHouseholdId] = useState("");
  const [canAuthor, setCanAuthor] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showPoints, setShowPoints] = useState(true);

  // Create modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newSlateName, setNewSlateName] = useState("");
  const [newSlateSchedule, setNewSlateSchedule] = useState<Schedule | null>(null);
  const [newSlateMode, setNewSlateMode] = useState<AssignmentMode>("rotate");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Edit settings modal state
  const [editingSlate, setEditingSlate] = useState<Slate | null>(null);
  const [editName, setEditName] = useState("");
  const [editSchedule, setEditSchedule] = useState<Schedule | null>(null);
  const [editMode, setEditMode] = useState<AssignmentMode>("rotate");
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // Delete confirm state
  const [deleteTarget, setDeleteTarget] = useState<Slate | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Builder state
  const [buildingSlateId, setBuildingSlateId] = useState<string | null>(null);
  const [buildingSlateExplicitTaskIds, setBuildingSlateExplicitTaskIds] = useState<string[]>([]);
  const [buildingSlateAutoIncludeTagIds, setBuildingSlateAutoIncludeTagIds] = useState<string[]>([]);
  const [buildingSlateOverrides, setBuildingSlateOverrides] = useState<Record<string, number | null>>({});
  const [dirtyOverrideTaskIds, setDirtyOverrideTaskIds] = useState<string[]>([]);
  const [buildingSlateTaskInfo, setBuildingSlateTaskInfo] = useState<Record<string, SlateTaskInfo>>({});
  const [buildingSlateAdjustments, setBuildingSlateAdjustments] = useState<Record<string, number | null>>({});
  const [dirtyAdjustmentKeys, setDirtyAdjustmentKeys] = useState<string[]>([]);
  const [buildingSlateCast, setBuildingSlateCast] = useState<CastMember[]>([]);
  const [slateConflicts, setSlateConflicts] = useState<SlateTaskConflict[]>([]);
  const [conflictsCheckedOn, setConflictsCheckedOn] = useState<string | null>(null);
  const [reconcileFailed, setReconcileFailed] = useState(false);
  const [slateReconcile, setSlateReconcile] = useState<ReconcileSummary | null>(null);
  const [savingBuilder, setSavingBuilder] = useState(false);

  const dataLoadedRef = useRef(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const authRes = await fetch("/api/auth/me", { credentials: "include" });
      if (!authRes.ok) throw new Error("Not authenticated");
      const auth = await authRes.json();
      if (!auth.householdId) throw new Error("No household ID");
      setHouseholdId(auth.householdId);
      setCanAuthor(Boolean(auth.canAuthor));
      setShowPoints(Boolean(auth.pointsEnabled));

      const fid = auth.householdId;
      const [slatesRes, tasksRes, tagsRes] = await Promise.all([
        fetch(`/api/slates?householdId=${fid}`, { credentials: "include" }),
        fetch(`/api/tasks?householdId=${fid}`, { credentials: "include" }),
        fetch(`/api/tags?householdId=${fid}`, { credentials: "include" }),
      ]);
      if (!slatesRes.ok || !tasksRes.ok || !tagsRes.ok) {
        throw new Error("Failed to load slates");
      }
      setSlates((await slatesRes.json()) || []);
      setTasks((await tasksRes.json()) || []);
      setTags((await tagsRes.json()) || []);
    } catch (err) {
      error({ err }, "Load slates failed");
      setLoadError(err instanceof Error ? err.message : "Failed to load slates");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authChecked) return;
    if (dataLoadedRef.current) return;
    dataLoadedRef.current = true;
    if (typeof window !== "undefined") document.title = "Choretle - Slates";
    void loadAll();
  }, [authChecked, loadAll]);

  const handleNewScheduleChange = useCallback((schedule: Schedule) => {
    setNewSlateSchedule(schedule);
  }, []);

  const handleEditScheduleChange = useCallback((schedule: Schedule) => {
    setEditSchedule(schedule);
  }, []);

  async function handleCreateSlate() {
    if (!newSlateName.trim() || creating) return;
    setCreating(true);
    setCreateError(null);

    try {
      const res = await fetch(`/api/slates?householdId=${householdId}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newSlateName.trim(),
          schedule: newSlateSchedule,
          assignmentMode: newSlateMode,
        }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to create slate");
      }

      const data = await res.json();
      setSlates((prev) => [...prev, data]);
      setNewSlateName("");
      setNewSlateSchedule(null);
      setNewSlateMode("rotate");
      setShowCreateModal(false);
      showToast("Slate created.", "success");
    } catch (err) {
      error({ err }, "Create slate failed");
      setCreateError(err instanceof Error ? err.message : "Failed to create slate");
    } finally {
      setCreating(false);
    }
  }

  function openEditSettings(slate: Slate) {
    setEditingSlate(slate);
    setEditName(slate.name);
    setEditSchedule(parseSchedule(slate.schedule));
    setEditMode(normaliseAssignmentMode(slate.assignmentMode));
    setSettingsError(null);
  }

  async function handleSaveSettings() {
    if (!editingSlate || !editName.trim() || savingSettings) return;
    setSavingSettings(true);
    setSettingsError(null);

    try {
      const res = await fetch(`/api/slates/${editingSlate.id}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName.trim(),
          schedule: editSchedule ?? undefined,
          assignmentMode: editMode,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to update slate");
      }
      const updated = await res.json();
      setSlates((prev) =>
        prev.map((s) => (s.id === editingSlate.id ? { ...s, ...updated } : s)),
      );
      setEditingSlate(null);
      showToast("Slate settings updated.", "success");
    } catch (err) {
      error({ err }, "Update slate settings failed");
      setSettingsError(err instanceof Error ? err.message : "Failed to update slate");
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleConfirmDeleteSlate() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);

    try {
      const res = await fetch(`/api/slates/${deleteTarget.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to delete slate");
      setSlates((prev) => prev.filter((s) => s.id !== deleteTarget.id));
      showToast("Slate deleted.", "info");
      setDeleteTarget(null);
    } catch (err) {
      error({ err }, "Delete slate failed");
      showToast("Failed to delete slate.", "error");
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  async function handleStartBuilding(slateId: string) {
    try {
      const [tasksRes, adjustmentsRes, rotationsRes] = await Promise.all([
        fetch(`/api/slates/${slateId}/tasks?householdId=${householdId}`, { credentials: "include" }),
        fetch(`/api/slates/${slateId}/adjustments?householdId=${householdId}`, { credentials: "include" }),
        fetch(`/api/rotations?householdId=${householdId}&slateId=${slateId}`, { credentials: "include" }),
      ]);
      if (!tasksRes.ok) throw new Error("Failed to fetch slate tasks");
      const data = await tasksRes.json();

      const overrides: Record<string, number | null> = {};
      const taskInfo: Record<string, SlateTaskInfo> = {};
      for (const task of data.tasks || []) {
        overrides[task.id] = task.pointsOverride ?? null;
        taskInfo[task.id] = { slateTaskId: task.slateTaskId, points: task.points ?? null };
      }

      const adjustments: Record<string, number | null> = {};
      if (adjustmentsRes.ok) {
        const rows = (await adjustmentsRes.json()) as Array<{
          slateTaskId: string;
          userId: string;
          adjustment: number | null;
        }>;
        for (const row of rows || []) {
          adjustments[`${row.slateTaskId}|${row.userId}`] = row.adjustment;
        }
      }

      let cast: CastMember[] = [];
      if (rotationsRes.ok) {
        const rotations = await rotationsRes.json();
        const slate = (rotations.slates || []).find((s: any) => s.id === slateId);
        cast = (slate?.assignments || []).map((a: any) => ({
          userId: a.userId,
          userName: a.userName || "Unnamed",
        }));
      }

      setBuildingSlateId(slateId);
      setSlateConflicts([]);
      setConflictsCheckedOn(null);
      setReconcileFailed(false);
      setSlateReconcile(null);
      setBuildingSlateExplicitTaskIds(data.explicitTaskIds || []);
      setBuildingSlateAutoIncludeTagIds(data.autoIncludeTagIds || []);
      setBuildingSlateOverrides(overrides);
      setBuildingSlateTaskInfo(taskInfo);
      setDirtyOverrideTaskIds([]);
      setBuildingSlateAdjustments(adjustments);
      setDirtyAdjustmentKeys([]);
      setBuildingSlateCast(cast);
    } catch (err) {
      error({ err }, "Start building failed");
      showToast("Failed to load slate for editing.", "error");
    }
  }

  async function handleSaveSlate() {
    if (!buildingSlateId || savingBuilder) return;
    setSavingBuilder(true);

    try {
      const body: {
        explicitTaskIds: string[];
        autoIncludeTagIds: string[];
        pointsOverrides?: Record<string, number | null>;
      } = {
        explicitTaskIds: buildingSlateExplicitTaskIds,
        autoIncludeTagIds: buildingSlateAutoIncludeTagIds,
      };

      if (dirtyOverrideTaskIds.length > 0) {
        const pointsOverrides: Record<string, number | null> = {};
        for (const taskId of dirtyOverrideTaskIds) {
          if (buildingSlateExplicitTaskIds.includes(taskId)) {
            pointsOverrides[taskId] = buildingSlateOverrides[taskId] ?? null;
          }
        }
        if (Object.keys(pointsOverrides).length > 0) body.pointsOverrides = pointsOverrides;
      }

      const res = await fetch(`/api/slates/${buildingSlateId}/tasks`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const respBody = await res.text().catch(() => "");
        error({ status: res.status, body: respBody }, "Save slate failed");
        showToast(`Failed to save slate (${res.status}).`, "error");
        return;
      }

      setDirtyOverrideTaskIds([]);

      if (dirtyAdjustmentKeys.length > 0) {
        const adjustments = dirtyAdjustmentKeys.map((key) => {
          const [slateTaskId, userId] = key.split("|");
          return { slateTaskId, userId, adjustment: buildingSlateAdjustments[key] ?? null };
        });
        const adjustmentsRes = await fetch(`/api/slates/${buildingSlateId}/adjustments`, {
          method: "PUT",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ adjustments }),
        });
        if (!adjustmentsRes.ok) {
          error({ status: adjustmentsRes.status }, "Save adjustments failed");
          showToast("Slate saved, but points adjustments failed.", "error");
          return;
        }
        setDirtyAdjustmentKeys([]);
      }

      const saved = await res.json().catch(() => ({}));
      const conflicts: SlateTaskConflict[] = Array.isArray(saved?.conflicts) ? saved.conflicts : [];
      setSlateConflicts(conflicts);
      setConflictsCheckedOn(saved?.checkedOn ?? null);
      const failed = saved?.reconcile == null;
      setReconcileFailed(failed);
      const summary: ReconcileSummary | null = saved?.reconcile ?? null;
      setSlateReconcile(summary);
      showToast("Slate saved.", "success");
      if (conflicts.length === 0 && !failed && !reconciledSomething(summary)) {
        setBuildingSlateId(null);
      }

      try {
        const infoRes = await fetch(`/api/slates/${buildingSlateId}/tasks?householdId=${householdId}`, {
          credentials: "include",
        });
        if (infoRes.ok) {
          const infoData = await infoRes.json();
          const taskInfo: Record<string, SlateTaskInfo> = {};
          for (const task of infoData.tasks || []) {
            taskInfo[task.id] = { slateTaskId: task.slateTaskId, points: task.points ?? null };
          }
          setBuildingSlateTaskInfo(taskInfo);
        }
      } catch {
        // Refreshes on reopen.
      }
    } catch (err) {
      error({ err: String(err) }, "Save slate failed");
      showToast("Failed to save slate configuration.", "error");
    } finally {
      setSavingBuilder(false);
    }
  }

  if (!authChecked) {
    return (
      <PageShell mode="command">
        <PageLoader label="Checking authentication..." />
      </PageShell>
    );
  }
  if (loading) {
    return (
      <PageShell mode="command">
        <PageLoader label="Loading slates..." />
      </PageShell>
    );
  }
  if (loadError) {
    return (
      <PageShell mode="command">
        <PageHeader title="Slates" />
        <Card variant="command">
          <EmptyState
            icon={<AlertTriangle size={32} />}
            title="Couldn't load slates"
            message={loadError}
            action={
              <Button variant="accent" onClick={() => void loadAll()}>
                Try again
              </Button>
            }
          />
        </Card>
      </PageShell>
    );
  }

  const buildingSlate = slates.find((s) => s.id === buildingSlateId) ?? null;

  if (buildingSlateId) {
    return (
      <PageShell mode="command">
        <PageHeader
          title={buildingSlate ? `Configure ${buildingSlate.name}` : "Configure Slate"}
          subtitle="Pick explicit tasks, optional tag rules, and per-person point adjustments."
          actions={
            buildingSlate && canAuthor ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<Settings size={16} />}
                onClick={() => openEditSettings(buildingSlate)}
              >
                Edit settings
              </Button>
            ) : undefined
          }
        />
        <SlateBuilderPanel
          tasks={tasks}
          tags={tags}
          explicitTaskIds={buildingSlateExplicitTaskIds}
          autoIncludeTagIds={buildingSlateAutoIncludeTagIds}
          pointsOverrides={buildingSlateOverrides}
          slateTaskInfo={buildingSlateTaskInfo}
          adjustments={buildingSlateAdjustments}
          adjustmentCast={buildingSlateCast}
          showPoints={showPoints}
          saving={savingBuilder}
          onChangePointsOverride={(taskId, value) => {
            setBuildingSlateOverrides((prev) => ({ ...prev, [taskId]: value }));
            setDirtyOverrideTaskIds((prev) => (prev.includes(taskId) ? prev : [...prev, taskId]));
          }}
          onChangeAdjustment={(slateTaskId, userId, value) => {
            const key = `${slateTaskId}|${userId}`;
            setBuildingSlateAdjustments((prev) => ({ ...prev, [key]: value }));
            setDirtyAdjustmentKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
          }}
          onToggleTask={(taskId) =>
            setBuildingSlateExplicitTaskIds((prev) =>
              prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId],
            )
          }
          onToggleTag={(tagId) =>
            setBuildingSlateAutoIncludeTagIds((prev) =>
              prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
            )
          }
          conflicts={slateConflicts}
          conflictsCheckedOn={conflictsCheckedOn}
          reconcileFailed={reconcileFailed}
          reconcile={slateReconcile}
          onSave={handleSaveSlate}
          onCancel={() => {
            setBuildingSlateId(null);
            setSlateConflicts([]);
            setSlateReconcile(null);
            setDirtyOverrideTaskIds([]);
            setDirtyAdjustmentKeys([]);
          }}
        />
        {editingSlate && (
          <Modal
            open={Boolean(editingSlate)}
            onClose={() => setEditingSlate(null)}
            title="Edit Slate Settings"
          >
            <SlateSettingsForm
              name={editName}
              setName={setEditName}
              schedule={editSchedule}
              onScheduleChange={handleEditScheduleChange}
              mode={editMode}
              setMode={setEditMode}
              error={settingsError}
              busy={savingSettings}
              submitLabel="Save Settings"
              onSubmit={handleSaveSettings}
              onCancel={() => setEditingSlate(null)}
            />
          </Modal>
        )}
      </PageShell>
    );
  }

  return (
    <PageShell mode="command">
      <PageHeader
        title="Slates"
        subtitle="Create and configure chore slates with tasks, schedules, and assignment rules."
        actions={
          canAuthor ? (
            <Button
              variant="accent"
              icon={<Plus size={16} />}
              onClick={() => {
                setCreateError(null);
                setShowCreateModal(true);
              }}
            >
              New Slate
            </Button>
          ) : undefined
        }
      />

      <section className="space-y-4">
        <h2 className="font-display text-lg font-bold text-ink">
          Your Slates ({slates.length})
        </h2>
        {slates.length === 0 ? (
          <Card variant="command">
            <EmptyState
              icon={<span className="text-2xl">📋</span>}
              title="No slates yet"
              message="Create a slate to organize recurring chores!"
              action={
                canAuthor ? (
                  <Button
                    variant="accent"
                    icon={<Plus size={16} />}
                    onClick={() => {
                      setCreateError(null);
                      setShowCreateModal(true);
                    }}
                  >
                    New Slate
                  </Button>
                ) : undefined
              }
            />
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {slates.map((slate) => {
              const sched = parseSchedule(slate.schedule);
              return (
                <Card key={slate.id} variant="command" accent="sunny" className="p-5 flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="font-display text-lg font-bold text-ink truncate">
                        {slate.name}
                      </h3>
                      {slate.description && (
                        <p className="text-sm text-ink-muted mt-0.5 line-clamp-2">
                          {slate.description}
                        </p>
                      )}
                    </div>
                    {canAuthor && (
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(slate)}
                        className="size-9 shrink-0 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-coral-ink hover:bg-coral-soft transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
                        title={`Delete ${slate.name}`}
                        aria-label={`Delete slate: ${slate.name}`}
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Badge status="neutral">
                      {sched ? scheduleLabel(sched) : `${slate.frequency} · every ${slate.interval}d`}
                    </Badge>
                    <Badge status="info">
                      {ASSIGNMENT_MODES.find(
                        (m) => m.value === normaliseAssignmentMode(slate.assignmentMode),
                      )?.label}
                    </Badge>
                  </div>

                  <div className="mt-auto pt-2 flex flex-wrap gap-2">
                    {canAuthor && (
                      <>
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => handleStartBuilding(slate.id)}
                        >
                          Configure Tasks &amp; Tags
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Settings size={14} />}
                          onClick={() => openEditSettings(slate)}
                        >
                          Edit settings
                        </Button>
                      </>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <Modal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Create New Slate"
      >
        <SlateSettingsForm
          name={newSlateName}
          setName={setNewSlateName}
          schedule={newSlateSchedule}
          onScheduleChange={handleNewScheduleChange}
          mode={newSlateMode}
          setMode={setNewSlateMode}
          error={createError}
          busy={creating}
          submitLabel="Create Slate"
          onSubmit={handleCreateSlate}
          onCancel={() => setShowCreateModal(false)}
        />
      </Modal>

      <Modal
        open={Boolean(editingSlate)}
        onClose={() => setEditingSlate(null)}
        title="Edit Slate Settings"
      >
        <SlateSettingsForm
          name={editName}
          setName={setEditName}
          schedule={editSchedule}
          onScheduleChange={handleEditScheduleChange}
          mode={editMode}
          setMode={setEditMode}
          error={settingsError}
          busy={savingSettings}
          submitLabel="Save Settings"
          onSubmit={handleSaveSettings}
          onCancel={() => setEditingSlate(null)}
        />
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete slate?"
        message={
          deleteTarget
            ? `Are you sure you want to delete "${deleteTarget.name}"? This removes associated rotations and task assignments.`
            : ""
        }
        confirmLabel="Delete"
        destructive
        busy={deleting}
        onConfirm={() => void handleConfirmDeleteSlate()}
        onCancel={() => setDeleteTarget(null)}
      />
    </PageShell>
  );
}

function SlateSettingsForm({
  name,
  setName,
  schedule,
  onScheduleChange,
  mode,
  setMode,
  error: formError,
  busy,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  name: string;
  setName: (v: string) => void;
  schedule: Schedule | null;
  onScheduleChange: (s: Schedule) => void;
  mode: AssignmentMode;
  setMode: (m: AssignmentMode) => void;
  error: string | null;
  busy: boolean;
  submitLabel: string;
  onSubmit: () => void | Promise<void>;
  onCancel: () => void;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit();
      }}
      className="space-y-4"
    >
      <FormField label="Slate Name *" htmlFor="slate-name-input">
        <Input
          id="slate-name-input"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g., Kitchen Cleaning"
          required
        />
      </FormField>

      <ScheduleEditor value={schedule} onChange={onScheduleChange} />

      <fieldset className="space-y-2">
        <legend className="block text-sm font-bold text-ink mb-1">Who does it?</legend>
        {ASSIGNMENT_MODES.map((opt) => (
          <label
            key={opt.value}
            className={`flex items-start gap-2.5 p-2.5 rounded-xl border-2 cursor-pointer transition ${
              mode === opt.value
                ? "border-grape bg-grape-soft/60"
                : "border-ink/12 hover:border-grape/40"
            }`}
          >
            <input
              type="radio"
              name="slate-assignment-mode"
              value={opt.value}
              checked={mode === opt.value}
              onChange={() => setMode(opt.value)}
              className="mt-1 accent-grape"
            />
            <span>
              <span className="block text-sm font-bold text-ink">{opt.label}</span>
              <span className="block text-xs text-ink-muted">{opt.description}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {formError && (
        <p role="alert" className="text-sm font-bold text-coral-ink">
          {formError}
        </p>
      )}

      <div className="flex gap-2 pt-2">
        <Button
          type="submit"
          variant="accent"
          disabled={!name.trim() || busy}
          className="flex-1"
        >
          {busy ? "Saving..." : submitLabel}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function weekdayNameOf(localDate: string | null): string | null {
  if (!localDate) return null;
  const parsed = new Date(`${localDate}T12:00:00`);
  if (isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(undefined, { weekday: "long" });
}

function reconciledSomething(summary: ReconcileSummary | null): boolean {
  if (!summary) return false;
  return summary.added + summary.updated + summary.removed + summary.lost > 0;
}

function describeReconcile(summary: ReconcileSummary): string {
  const chore = (count: number) => `${count} chore${count === 1 ? "" : "s"}`;
  const parts: string[] = [];
  if (summary.added > 0) parts.push(`${chore(summary.added)} added`);
  if (summary.updated > 0) parts.push(`${chore(summary.updated)} updated`);
  if (summary.removed > 0) parts.push(`${chore(summary.removed)} removed`);
  if (summary.lost > 0) parts.push(`${chore(summary.lost)} retired`);
  return parts.join(", ");
}

function SlateBuilderPanel({
  tasks,
  tags,
  explicitTaskIds,
  autoIncludeTagIds,
  pointsOverrides,
  slateTaskInfo,
  adjustments,
  adjustmentCast,
  showPoints,
  saving,
  conflicts,
  conflictsCheckedOn,
  reconcile,
  reconcileFailed,
  onToggleTask,
  onToggleTag,
  onChangePointsOverride,
  onChangeAdjustment,
  onSave,
  onCancel,
}: {
  tasks: Task[];
  tags: Tag[];
  explicitTaskIds: string[];
  autoIncludeTagIds: string[];
  pointsOverrides: Record<string, number | null>;
  slateTaskInfo: Record<string, SlateTaskInfo>;
  adjustments: Record<string, number | null>;
  adjustmentCast: CastMember[];
  showPoints: boolean;
  saving: boolean;
  conflicts: SlateTaskConflict[];
  conflictsCheckedOn: string | null;
  reconcileFailed: boolean;
  reconcile: ReconcileSummary | null;
  onToggleTask: (taskId: string) => void;
  onToggleTag: (tagId: string) => void;
  onChangePointsOverride: (taskId: string, value: number | null) => void;
  onChangeAdjustment: (slateTaskId: string, userId: string, value: number | null) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  if (!tasks.length) {
    return (
      <Card variant="command">
        <EmptyState
          icon={<span className="text-2xl">📋</span>}
          title="No tasks available"
          message="Create some tasks first before configuring slates."
          action={
            <Button variant="accent" href="/tasks/new">
              Create Task
            </Button>
          }
        />
      </Card>
    );
  }

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const availableTasks = tasks.filter((task) => {
    const isSelected = explicitTaskIds.includes(task.id);
    const matchesSearch = !normalizedQuery || task.name.toLowerCase().includes(normalizedQuery);
    return !isSelected && matchesSearch;
  });

  const selectedTasks = tasks.filter((task) => {
    const isSelected = explicitTaskIds.includes(task.id);
    const matchesSearch = !normalizedQuery || task.name.toLowerCase().includes(normalizedQuery);
    return isSelected && matchesSearch;
  });

  const tagMatchedIds = new Set<string>();
  for (const tagId of autoIncludeTagIds) {
    for (const task of tasks) {
      if (task.tagIds?.includes(tagId)) tagMatchedIds.add(task.id);
    }
  }
  const effectiveTasks = tasks.filter(
    (t) => explicitTaskIds.includes(t.id) || tagMatchedIds.has(t.id),
  );

  const conflictDay = weekdayNameOf(conflictsCheckedOn);
  const changedToday = reconciledSomething(reconcile);
  const stayOpen = conflicts.length > 0 || changedToday;

  return (
    <div className="space-y-6 pb-20">
      {changedToday && reconcile && (
        <section
          aria-live="polite"
          className="rounded-xl border-2 border-teal bg-teal-soft p-4 space-y-1"
        >
          <h2 className="text-sm font-bold text-teal-ink flex items-center gap-2">
            <ListChecks size={16} aria-hidden="true" />
            Today&apos;s list updated
          </h2>
          <p className="text-xs text-ink">{describeReconcile(reconcile)}.</p>
        </section>
      )}

      {reconcileFailed && (
        <section
          aria-live="polite"
          className="rounded-xl border-2 border-coral bg-coral-soft p-3 text-xs text-coral-ink font-bold"
        >
          Saved, but today&apos;s list could not be updated. Save again to retry.
        </section>
      )}

      {conflicts.length > 0 && (
        <section
          aria-live="polite"
          className="rounded-xl border-2 border-sunny bg-sunny-soft p-4 space-y-2"
        >
          <h2 className="text-sm font-bold text-sunny-ink flex items-center gap-2">
            <AlertTriangle size={16} aria-hidden="true" />
            Saved — with a heads-up{conflictDay ? ` for ${conflictDay}` : ""}
          </h2>
          <ul className="space-y-1.5">
            {conflicts.map((conflict) => (
              <li key={conflict.taskId} className="text-xs text-ink">
                <span className="font-bold">{conflict.taskName}</span>
                {conflict.viaTag ? ` (pulled in by the ${conflict.viaTag} tag)` : ""} is also in{" "}
                <span className="font-bold">{conflict.slateNames.join(", ")}</span>.
              </li>
            ))}
          </ul>
        </section>
      )}

      <Input
        type="search"
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        placeholder="Search tasks by name..."
        aria-label="Search tasks by name"
      />

      {/* Compact Explicit Task Matrix */}
      <Card variant="command" accent="teal" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-lg font-bold text-ink">
            Explicit Tasks ({selectedTasks.length})
          </h2>
        </div>

        {selectedTasks.length === 0 ? (
          <p className="text-sm text-ink-muted">No explicit tasks selected yet.</p>
        ) : (
          <div className="divide-y divide-ink/10 border border-ink/10 rounded-xl overflow-hidden">
            {selectedTasks.map((task) => {
              const override = pointsOverrides[task.id] ?? null;
              const resolved = override ?? task.points;
              const info = slateTaskInfo[task.id];
              const isExpanded = expandedTaskId === task.id;
              return (
                <div key={task.id} className="bg-white">
                  <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-ink truncate">{task.name}</p>
                      {showPoints && (
                        <div className="flex items-center gap-2 mt-0.5">
                          <TaskPoints points={resolved} showPoints={showPoints} />
                          <span className="text-xs text-ink-muted">
                            {override === null ? "inherits task" : "override"}
                          </span>
                        </div>
                      )}
                    </div>

                    {showPoints && (
                      <div className="flex items-center gap-1.5">
                        <label htmlFor={`override-${task.id}`} className="text-xs font-bold text-ink-muted">
                          Pts
                        </label>
                        <Input
                          id={`override-${task.id}`}
                          type="number"
                          min={0}
                          step={1}
                          value={override === null ? "" : String(override)}
                          placeholder="Auto"
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw === "") onChangePointsOverride(task.id, null);
                            else {
                              const value = Number(raw);
                              if (Number.isFinite(value)) onChangePointsOverride(task.id, value);
                            }
                          }}
                          className="w-20 py-1.5 text-right"
                        />
                      </div>
                    )}

                    {showPoints && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedTaskId(isExpanded ? null : task.id)}
                      >
                        Adjustments
                        <ChevronDown
                          size={14}
                          className={isExpanded ? "rotate-180 transition-transform" : "transition-transform"}
                        />
                      </Button>
                    )}

                    <Button variant="ghost" size="sm" onClick={() => onToggleTask(task.id)}>
                      Remove
                    </Button>
                  </div>

                  {isExpanded && (
                    <div className="bg-alabaster px-4 py-3 border-t border-ink/10 space-y-2">
                      {!info ? (
                        <p className="text-xs text-ink-muted">
                          Save the slate once to set per-person adjustments for this task.
                        </p>
                      ) : adjustmentCast.length === 0 ? (
                        <p className="text-xs text-ink-muted">
                          No cast yet — add people to this slate in Rotations first.
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {adjustmentCast.map((member) => {
                            const key = `${info.slateTaskId}|${member.userId}`;
                            const value = adjustments[key];
                            return (
                              <label key={member.userId} className="flex items-center justify-between gap-2 bg-white rounded-lg border border-ink/10 px-3 py-2">
                                <span className="text-xs font-bold text-ink truncate">
                                  {member.userName}
                                </span>
                                <span className="flex items-center gap-1 shrink-0">
                                  <Input
                                    type="number"
                                    step={1}
                                    value={value === null || value === undefined ? "" : String(value)}
                                    placeholder="0"
                                    aria-label={`Adjustment for ${member.userName}`}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      if (raw === "") onChangeAdjustment(info.slateTaskId, member.userId, null);
                                      else {
                                        const v = Number(raw);
                                        if (Number.isFinite(v)) onChangeAdjustment(info.slateTaskId, member.userId, v);
                                      }
                                    }}
                                    className="w-16 py-1 px-2 text-right"
                                  />
                                  <span className="text-xs text-ink-muted">pts</span>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Available Tasks */}
      <Card variant="command" className="space-y-3">
        <h2 className="font-display text-lg font-bold text-ink">
          Available Tasks ({availableTasks.length})
        </h2>
        {availableTasks.length === 0 ? (
          <p className="text-sm text-ink-muted">
            {normalizedQuery
              ? `No tasks match "${searchQuery}".`
              : "All tasks have been added to this slate."}
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {availableTasks.map((task) => (
              <button
                key={task.id}
                type="button"
                onClick={() => onToggleTask(task.id)}
                className="flex items-center justify-between gap-2 p-3 bg-alabaster rounded-xl border border-ink/12 hover:border-grape/50 transition-colors text-left"
              >
                <div className="min-w-0">
                  <p className="font-bold text-sm text-ink truncate">{task.name}</p>
                  <TaskPoints points={task.points} showPoints={showPoints} className="mt-1" />
                </div>
                <span className="text-grape font-bold text-lg shrink-0" aria-hidden="true">+</span>
              </button>
            ))}
          </div>
        )}
      </Card>

      {/* Auto-Include by Tags (works gracefully with 0 tags) */}
      <Card variant="command" accent="sunny" className="space-y-3">
        <h2 className="font-display text-lg font-bold text-ink">Auto-Include Tasks by Tag</h2>
        {tags.length === 0 ? (
          <p className="text-sm text-ink-muted">
            No tags created yet. You can still build this slate with explicit tasks above.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {tags.map((tag) => (
              <TagPill
                key={tag.id}
                active={autoIncludeTagIds.includes(tag.id)}
                onClick={() => onToggleTag(tag.id)}
              >
                {tag.name}
              </TagPill>
            ))}
          </div>
        )}
      </Card>

      {/* Effective Preview */}
      <Card variant="command" accent="grape" className="space-y-2">
        <h2 className="font-display text-lg font-bold text-ink">
          Effective Tasks Preview ({effectiveTasks.length})
        </h2>
        {effectiveTasks.length === 0 ? (
          <p className="text-sm text-ink-muted">No tasks will be included yet.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {effectiveTasks.map((task) => (
              <Badge key={task.id} status={explicitTaskIds.includes(task.id) ? "info" : "neutral"}>
                {task.name}
              </Badge>
            ))}
          </div>
        )}
      </Card>

      {/* Sticky Save Bar */}
      <div className="sticky bottom-0 z-20 flex items-center justify-end gap-3 rounded-xl border border-ink/15 bg-white/95 backdrop-blur px-4 py-3 shadow-lg">
        <Button variant="ghost" onClick={onCancel} disabled={saving}>
          {stayOpen ? "Done" : "Cancel"}
        </Button>
        <Button variant="accent" onClick={onSave} disabled={saving}>
          {saving ? "Saving..." : stayOpen ? "Save Again" : "Save Slate Configuration"}
        </Button>
      </div>
    </div>
  );
}
