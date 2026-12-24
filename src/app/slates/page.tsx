"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { PageShell, PageHeader, EmptyState, PageLoader, Card, Badge } from "@/components/ui";
import { TagPill, Button } from "@/components/ui";
import { ScheduleEditor } from "@/components/ScheduleEditor";
import { Trash2, Plus, X, AlertTriangle, ListChecks } from "lucide-react";
import { error } from "@/lib/logger";
import { formatPoints, isNoPoints, shouldShowPointsBadge } from "@/lib/points/display";
import { ASSIGNMENT_MODES, normaliseAssignmentMode, type AssignmentMode } from "@/lib/slateMode";
import type { SlateTaskConflict } from "@/lib/slateConflicts";
import type { ReconcileSummary } from "@/lib/reconcile";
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

interface Schedule {
  type: "weekly" | "monthly-day" | "monthly-week-pattern";
  daysOfWeek?: number[];
  interval?: number;
  monthDays?: number[];
  weekOfMonth?: number;
  dayOfWeek?: number;
}

interface Slate {
  id: string;
  name: string;
  description?: string;
  roomLocation?: string;
  frequency: string;
  interval: number;
  isActive: boolean;
  assignmentMode?: AssignmentMode;
  taskCount?: number;
}

/** P4b-i rule: null = "No points", 0 = hidden, positive = badge. */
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
    return <span className={`text-xs text-ink/60 ${className ?? ""}`}>{formatPoints(points)}</span>;
  }
  if (!shouldShowPointsBadge(points)) return null;
  return (
    <Badge status="points" className={className}>
      {formatPoints(points)}
    </Badge>
  );
}

async function getHouseholdId(): Promise<string> {
  const res = await fetch("/api/auth/me", { credentials: "include" });
  if (!res.ok) throw new Error("Not authenticated");
  const data = await res.json();
  if (data.authenticated === false) throw new Error("Not authenticated");
  if (!data.householdId) throw new Error(data.authenticated ? "No household ID" : "Not authenticated");
  return data.householdId;
}

const fetchSlates = async () => {
  const fid = await getHouseholdId();
  const res = await fetch(`/api/slates?householdId=${fid}`, { credentials: "include" });
  if (!res.ok) throw new Error("Failed to fetch slates");
  return await res.json();
};

const fetchTasks = async () => {
  const fid = await getHouseholdId();
  const res = await fetch(`/api/tasks?householdId=${fid}`, { credentials: "include" });
  if (!res.ok) throw new Error("Failed to fetch tasks");
  return await res.json();
};

const fetchTags = async () => {
  const fid = await getHouseholdId();
  const res = await fetch(`/api/tags?householdId=${fid}`, { credentials: "include" });
  if (!res.ok) throw new Error("Failed to fetch tags");
  return await res.json();
};

export default function SlatesPage() {
  const authChecked = useAuthRedirect();
  const [slates, setSlates] = useState<Slate[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [notAuthenticated, setNotAuthenticated] = useState(false);

  const [newSlateName, setNewSlateName] = useState("");
  const [newSlateSchedule, setNewSlateSchedule] = useState<Schedule | null>(null);
  const [newSlateMode, setNewSlateMode] = useState<AssignmentMode>("rotate");

  const [buildingSlateId, setBuildingSlateId] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showPoints, setShowPoints] = useState(true);

  const [buildingSlateExplicitTaskIds, setBuildingSlateExplicitTaskIds] = useState<string[]>([]);
  const [buildingSlateAutoIncludeTagIds, setBuildingSlateAutoIncludeTagIds] = useState<string[]>([]);
  // Per-task points overrides (`null` inherits the task, `0` is explicit zero).
  const [buildingSlateOverrides, setBuildingSlateOverrides] = useState<Record<string, number | null>>({});
  const [dirtyOverrideTaskIds, setDirtyOverrideTaskIds] = useState<string[]>([]);
  const [buildingSlateTaskInfo, setBuildingSlateTaskInfo] = useState<Record<string, SlateTaskInfo>>({});
  // Per-(slate task, user) adjustments, keyed `slateTaskId|userId`.
  const [buildingSlateAdjustments, setBuildingSlateAdjustments] = useState<Record<string, number | null>>({});
  const [dirtyAdjustmentKeys, setDirtyAdjustmentKeys] = useState<string[]>([]);
  const [buildingSlateCast, setBuildingSlateCast] = useState<CastMember[]>([]);
  // Same-day duplicate warning (D24): shown inline, never blocks the save.
  const [slateConflicts, setSlateConflicts] = useState<SlateTaskConflict[]>([]);
  const [conflictsCheckedOn, setConflictsCheckedOn] = useState<string | null>(null);
  const [reconcileFailed, setReconcileFailed] = useState(false);
  // What the save did to today's list (P6, §8): also inline, also a confirmation.
  const [slateReconcile, setSlateReconcile] = useState<ReconcileSummary | null>(null);

  // Slate builder search/filter state

  const dataLoadedRef = useRef(false);

  useEffect(() => {
    if (!authChecked) return;
    if (dataLoadedRef.current) return;
    dataLoadedRef.current = true;
    if (typeof window !== "undefined") document.title = "Choretle - Slates";
    fetch("/api/auth/me", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((auth) => {
        if (auth) setShowPoints(Boolean(auth.pointsEnabled));
      })
      .catch(() => {});
    Promise.all([fetchSlates(), fetchTasks(), fetchTags()]).then(([slates, tasks, tags]) => {
      if (!slates || !tasks || !tags) {
        setNotAuthenticated(true);
        return;
      }
      setSlates(slates);
      setTasks(tasks);
      setTags(tags);
      setLoading(false);
    }).catch(() => {
      setNotAuthenticated(true);
    });
  }, [authChecked]);

  async function handleCreateSlate() {
    if (!newSlateName.trim()) return;

    try {
      const fid = await getHouseholdId();
      const res = await fetch(`/api/slates?householdId=${fid}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newSlateName,
          schedule: newSlateSchedule,
          assignmentMode: newSlateMode,
        }),
        credentials: "include",
      });

      if (!res.ok) throw new Error("Failed to create slate");

      const data = await res.json();
      setSlates(prev => [...prev, data]);
      setNewSlateName("");
      setNewSlateMode("rotate");
    } catch (err) {
      error({ err: err }, "Create slate failed");
      alert("Failed to create slate");
    }
  }

  async function handleDeleteSlate(slateId: string, slateName: string) {
    if (!confirm(`Are you sure you want to delete "${slateName}"? This will also remove all associated rotations and task assignments.`)) {
      return;
    }

    try {
      const res = await fetch(`/api/slates/${slateId}`, {
        method: "DELETE",
        credentials: "include",
      });

      if (!res.ok) throw new Error("Failed to delete slate");

      setSlates(prev => prev.filter(s => s.id !== slateId));
    } catch (err) {
      error({ err: err }, "Delete slate failed");
      alert("Failed to delete slate");
    }
  }

  async function handleStartBuilding(slateId: string) {
    try {
      const fid = await getHouseholdId();
      const [tasksRes, adjustmentsRes, rotationsRes] = await Promise.all([
        fetch(`/api/slates/${slateId}/tasks?householdId=${fid}`, { credentials: "include" }),
        fetch(`/api/slates/${slateId}/adjustments?householdId=${fid}`, { credentials: "include" }),
        fetch(`/api/rotations?householdId=${fid}&slateId=${slateId}`, { credentials: "include" }),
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
      error({ err: err }, "Start building failed");
      alert("Failed to load slate for editing");
    }
  }

  async function handleSaveSlate() {
    if (!buildingSlateId) return;

    try {
      const body: {
        explicitTaskIds: string[];
        autoIncludeTagIds: string[];
        pointsOverrides?: Record<string, number | null>;
      } = {
        explicitTaskIds: buildingSlateExplicitTaskIds,
        autoIncludeTagIds: buildingSlateAutoIncludeTagIds,
      };

      // Only the rows the leader touched: an untouched override must keep its
      // stored value (the route leaves an unnamed key alone).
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
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        credentials: "include",
      });

      if (!res.ok) {
        const respBody = await res.text().catch(() => "");
        error({ status: res.status, body: respBody }, "Save slate failed");
        alert(`Failed to save slate (${res.status}): ${respBody || "Unknown error"}`);
        return;
      }

      setDirtyOverrideTaskIds([]);

      // Adjustments are a separate resource; send only what changed. Rows for
      // tasks added in this edit do not exist yet and so have no adjustment.
      if (dirtyAdjustmentKeys.length > 0) {
        const adjustments = dirtyAdjustmentKeys.map((key) => {
          const [slateTaskId, userId] = key.split("|");
          return { slateTaskId, userId, adjustment: buildingSlateAdjustments[key] ?? null };
        });
        const adjustmentsRes = await fetch(`/api/slates/${buildingSlateId}/adjustments`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ adjustments }),
          credentials: "include",
        });
        if (!adjustmentsRes.ok) {
          const respBody = await adjustmentsRes.text().catch(() => "");
          error({ status: adjustmentsRes.status, body: respBody }, "Save adjustments failed");
          alert(`Slate saved, but points adjustments failed (${adjustmentsRes.status}): ${respBody || "Unknown error"}`);
          return;
        }
        setDirtyAdjustmentKeys([]);
      }

      const saved = await res.json().catch(() => ({}));
      const conflicts: SlateTaskConflict[] = Array.isArray(saved?.conflicts) ? saved.conflicts : [];
      setSlateConflicts(conflicts);
      setConflictsCheckedOn(saved?.checkedOn ?? null);
      // `null` means today's list could not be converged. Nothing else closes
      // that gap — the tick and "Generate now" never top up an existing list —
      // so the save must not read as "and the day is current".
      const failed = saved?.reconcile == null;
      setReconcileFailed(failed);

      // The save already reached today's list (§8). Say what it changed, and keep
      // the builder open long enough to read it — a warning is not a reason to
      // throw the leader's work away, and neither is a confirmation.
      const summary: ReconcileSummary | null = saved?.reconcile ?? null;
      setSlateReconcile(summary);
      // Stay open when there is something to read: a warning, a confirmation, or
      // the failure line (a closed panel is how "saved" silently meant "stale").
      if (conflicts.length === 0 && !failed && !reconciledSomething(summary)) setBuildingSlateId(null);
      fetchTasks();
      // A task added in this save now has a slate_tasks row; refresh the map so
      // the adjustment controls stop saying "Save the slate once...".
      try {
        const fid = await getHouseholdId();
        const infoRes = await fetch(`/api/slates/${buildingSlateId}/tasks?householdId=${fid}`, {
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
        // The save already succeeded; the map refreshes on reopen regardless.
      }
    } catch (err) {
      error({ err: String(err) }, "Save slate failed");
      alert(`Failed to save slate configuration: ${String(err)}`);
    }
  }

  if (!authChecked) return <PageShell><PageLoader label="Checking authentication..." /></PageShell>;
  if (loading) return <PageShell><PageLoader label="Loading slates..." /></PageShell>;

  if (buildingSlateId) {
    return (
      <PageShell>
        <SlateBuilderPage
          tasks={tasks}
          tags={tags}
          explicitTaskIds={buildingSlateExplicitTaskIds}
          autoIncludeTagIds={buildingSlateAutoIncludeTagIds}
          pointsOverrides={buildingSlateOverrides}
          slateTaskInfo={buildingSlateTaskInfo}
          adjustments={buildingSlateAdjustments}
          adjustmentCast={buildingSlateCast}
          showPoints={showPoints}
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
            setBuildingSlateExplicitTaskIds(prev =>
              prev.includes(taskId) ? prev.filter(id => id !== taskId) : [...prev, taskId]
            )
          }
          onToggleTag={(tagId) =>
            setBuildingSlateAutoIncludeTagIds(prev =>
              prev.includes(tagId) ? prev.filter(id => id !== tagId) : [...prev, tagId]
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
      </PageShell>
    );
  }

  return (
    <PageShell>
      {notAuthenticated ? (
        <main className="flex items-center justify-center min-h-[60vh]">
          <Card accent="coral" className="w-full max-w-md p-8 space-y-4">
            <h1 className="font-display text-2xl font-bold text-center text-ink">Not Signed In</h1>
            <p className="text-sm text-ink/60 text-center">
              You need to sign in to view slates. Please sign up or sign in first.
            </p>
            <div className="text-center mt-4">
              <Link href="/auth/signin">
                <Button variant="primary" size="lg" className="w-full">Sign In / Sign Up</Button>
              </Link>
            </div>
          </Card>
        </main>
      ) : loading ? (
        <PageLoader />
      ) : (
        <>
          <PageHeader title="Slates" subtitle="Create and configure chore slates with tasks and tags" />

          <main className="space-y-8">
        {/* Create Slate */}
        <section>
          <Card accent="coral" className="p-6 space-y-4">
            <h2 className="font-display text-xl font-bold text-ink mb-2">Create New Slate</h2>
            {slates.length === 0 && (
              <p className="text-sm text-ink/60">Click the + button below to create your first slate.</p>
            )}
          </Card>
        </section>

        {/* Slates List */}
        <section>
          <h2 className="font-display text-xl font-bold text-ink mb-4">Your Slates ({slates.length})</h2>
          {slates.length === 0 ? (
            <EmptyState icon={<span className="text-2xl">📋</span>} title="No slates yet" message="Create a slate to organize your chores!" />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {slates.map(slate => (
                <Card key={slate.id} accent="sunny" className="p-6 space-y-4 relative group">
                  <button
                    onClick={() => handleDeleteSlate(slate.id, slate.name)}
                    className="absolute top-3 right-3 text-ink/20 hover:text-coral transition opacity-0 group-hover:opacity-100"
                    title={`Delete ${slate.name}`}
                    aria-label={`Delete slate: ${slate.name}`}
                  >
                    <Trash2 size={16} />
                  </button>

                  <h3 className="font-display text-xl font-bold text-ink pr-4">{slate.name}</h3>
                  {slate.description && (
                    <p className="text-sm text-ink/60 mb-2">{slate.description}</p>
                  )}
                  <div className="flex items-center gap-2">
                    <Badge status="neutral" className="text-xs px-2 py-0.5">{slate.frequency}</Badge>
                    <Badge status="points" className="text-xs px-2 py-0.5">Every {slate.interval} day{slate.interval > 1 ? "s" : ""}</Badge>
                    <Badge status="neutral" className="text-xs px-2 py-0.5">
                      {ASSIGNMENT_MODES.find(m => m.value === normaliseAssignmentMode(slate.assignmentMode))?.label}
                    </Badge>
                  </div>
                  <Button variant="primary" onClick={() => handleStartBuilding(slate.id)}>
                    Configure Tasks &amp; Tags
                  </Button>
                </Card>
              ))}
            </div>
          )}
        </section>
      </main>

      {/* FAB: Create Slate */}
      <button
        onClick={() => setShowCreateModal(true)}
        className="fixed right-4 sm:right-8 bottom-8 z-30 flex items-center justify-center w-9 h-9 rounded-full bg-coral text-white shadow-lg shadow-coral/30 hover:-translate-y-0.5 hover:brightness-105 transition-all active:translate-y-0"
        aria-label="Create new slate"
      >
        <Plus size={20} />
      </button>

      {/* Create Slate Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center px-4">
          <div className="bg-white rounded-2xl shadow-lg max-w-sm w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-xl font-bold text-ink">Create New Slate</h3>
              <button onClick={() => setShowCreateModal(false)} className="text-ink/40 hover:text-ink transition">
                <X size={20} />
              </button>
            </div>

            <div>
              <label htmlFor="slate-name" className="block text-sm font-bold text-ink mb-1">
                Slate Name *
              </label>
              <input
                id="slate-name"
                type="text"
                value={newSlateName}
                onChange={(e) => setNewSlateName(e.target.value)}
                placeholder="e.g., Kitchen Cleaning"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    handleCreateSlate();
                    setShowCreateModal(false);
                  }
                }}
                className="w-full px-4 py-2.5 rounded-xl border-2 border-ink/15 bg-white font-bold text-ink focus:border-grape focus:outline-none"
                autoFocus
              />
            </div>

            <ScheduleEditor
              value={newSlateSchedule}
              onChange={(schedule) => setNewSlateSchedule(schedule)}
              className="pt-2"
            />

            {/* How the slate hands out its work (D19). One mode per slate. */}
            <fieldset className="pt-2">
              <legend className="block text-sm font-bold text-ink mb-1">Who does it?</legend>
              <div className="space-y-2">
                {ASSIGNMENT_MODES.map((mode) => (
                  <label
                    key={mode.value}
                    className={`flex items-start gap-2 p-2.5 rounded-xl border-2 cursor-pointer transition ${
                      newSlateMode === mode.value
                        ? "border-grape bg-grape/5"
                        : "border-ink/10 hover:border-grape/40"
                    }`}
                  >
                    <input
                      type="radio"
                      name="slate-assignment-mode"
                      value={mode.value}
                      checked={newSlateMode === mode.value}
                      onChange={() => setNewSlateMode(mode.value)}
                      className="mt-1 accent-grape"
                    />
                    <span>
                      <span className="block text-sm font-bold text-ink">{mode.label}</span>
                      <span className="block text-xs text-ink/60">{mode.description}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="flex gap-3 pt-2">
              <Button variant="primary" onClick={() => { handleCreateSlate(); setShowCreateModal(false); }} className="flex-1 justify-center">
                Create Slate
              </Button>
              <Button variant="ghost" onClick={() => setShowCreateModal(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}
          </>
        )}
    </PageShell>
  );
}

/** "Tuesday" from a `YYYY-MM-DD` key, without trusting the browser's timezone. */
function weekdayNameOf(localDate: string | null): string | null {
  if (!localDate) return null;
  const parsed = new Date(`${localDate}T12:00:00`);
  if (isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(undefined, { weekday: "long" });
}

/** Did reconcile change anything about today's list? */
function reconciledSomething(summary: ReconcileSummary | null): boolean {
  if (!summary) return false;
  return summary.added + summary.updated + summary.removed + summary.lost > 0;
}

/**
 * "2 chores added, 1 removed": what this save did to today's list.
 *
 * A chore the leader has already touched is left where it is (a comment, a photo
 * or any status but `todo` is enough), so "retired" is always work somebody had
 * already started rather than an edit quietly deleting it.
 */
function describeReconcile(summary: ReconcileSummary): string {
  const chore = (count: number) => `${count} chore${count === 1 ? "" : "s"}`;
  const parts: string[] = [];
  if (summary.added > 0) parts.push(`${chore(summary.added)} added`);
  if (summary.updated > 0) parts.push(`${chore(summary.updated)} updated`);
  if (summary.removed > 0) parts.push(`${chore(summary.removed)} removed`);
  if (summary.lost > 0) parts.push(`${chore(summary.lost)} retired`);
  return parts.join(", ");
}

function SlateBuilderPage({
  tasks,
  tags,
  explicitTaskIds,
  autoIncludeTagIds,
  pointsOverrides,
  slateTaskInfo,
  adjustments,
  adjustmentCast,
  showPoints,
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
  const [selectedTasks, setSelectedTasks] = useState<Task[]>([]);
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    setSelectedTasks(tasks.filter(t => explicitTaskIds.includes(t.id)));
  }, [tasks, explicitTaskIds]);

  // Filter available (unselected) tasks by search query
  const availableTasks = tasks.filter(task => {
    const isSelected = explicitTaskIds.includes(task.id);
    const matchesSearch = !searchQuery || task.name.toLowerCase().includes(searchQuery.toLowerCase());
    return !isSelected && matchesSearch;
  });

  // Filter selected tasks by search query
  const filteredSelectedTasks = selectedTasks.filter(task => {
    if (!searchQuery) return true;
    return task.name.toLowerCase().includes(searchQuery.toLowerCase());
  });

  const getTagMatchedTasks = () => {
    if (autoIncludeTagIds.length === 0) return new Set<string>();

    const matchedTaskIds = new Set<string>();
    for (const tagId of autoIncludeTagIds) {
      const tag = tags.find(t => t.id === tagId);
      if (tag) {
        tasks.forEach(task => {
          if (task.tagIds && task.tagIds.includes(tagId)) {
            matchedTaskIds.add(task.id);
          }
        });
      }
    }
    return matchedTaskIds;
  };

  const getEffectiveTasks = () => {
    const allIds = new Set(explicitTaskIds);
    for (const task of selectedTasks) {
      allIds.add(task.id);
    }

    const tagMatched = getTagMatchedTasks();
    for (const taskId of tagMatched) {
      allIds.add(taskId);
    }

    return tasks.filter(t => allIds.has(t.id));
  };

  if (!tasks.length && !tags.length) {
    return (
      <PageShell>
        <div className="min-h-screen bg-cream flex items-center justify-center p-8">
          <EmptyState icon={<span className="text-2xl">📋</span>} title="No tasks or tags available" message="Create some tasks and tags first before configuring slates." />
        </div>
      </PageShell>
    );
  }

  if (!tasks.length) {
    return (
      <PageShell>
        <div className="min-h-screen bg-cream flex items-center justify-center p-8">
          <EmptyState icon={<span className="text-2xl">📋</span>} title="No tasks available" message="Create some tasks first before configuring slates. Go to the Tasks page to add tasks." />
        </div>
      </PageShell>
    );
  }

  if (!tags.length) {
    return (
      <PageShell>
        <div className="min-h-screen bg-cream flex items-center justify-center p-8">
          <EmptyState icon={<span className="text-2xl">🏷</span>} title="No tags available" message="Create some tags first to auto-include tasks by tag." />
        </div>
      </PageShell>
    );
  }

  const conflictDay = weekdayNameOf(conflictsCheckedOn);
  const changedToday = reconciledSomething(reconcile);
  // Anything worth reading keeps the builder open: the duplicate warning and the
  // "what this did to today's list" confirmation both need a moment on screen.
  const stayOpen = conflicts.length > 0 || changedToday;

  return (
    <Card accent="coral" className="space-y-8 p-6">
        {/* Today's list was reconciled in the same request (§8, D7): the edit is
            already on the board, so say what it did instead of leaving the leader
            to go and look. Same inline, non-blocking style as the warning below. */}
        {changedToday && reconcile && (
          <section
            aria-live="polite"
            className="rounded-xl border-2 border-teal bg-teal/15 p-4 space-y-1"
          >
            <h2 className="text-sm font-bold text-ink flex items-center gap-2">
              <ListChecks size={16} aria-hidden="true" />
              Today&apos;s list updated
            </h2>
            <p className="text-xs text-ink/80">{describeReconcile(reconcile)}.</p>
            <p className="text-xs text-ink/60">
              Saved and applied now. Chores somebody has already started were left alone.
            </p>
          </section>
        )}

        {/* Same-day duplicates (D24): a warning, not a block. Both slates still
            create their own chore; this only spares the leader discovering it
            from a helper who was handed the same job twice. */}
        {reconcileFailed && (
          <section aria-live="polite" className="rounded-xl border-2 border-coral/40 bg-coral/10 p-3 text-xs text-ink/80">
            Saved, but <span className="font-bold">today&rsquo;s list could not be updated</span>.
            Save again to retry — the next edit is what catches the day up.
          </section>
        )}

        {conflicts.length > 0 && (
          <section
            aria-live="polite"
            className="rounded-xl border-2 border-sunny bg-sunny/15 p-4 space-y-2"
          >
            <h2 className="text-sm font-bold text-ink flex items-center gap-2">
              <AlertTriangle size={16} aria-hidden="true" />
              Saved — with a heads-up
              {conflictDay ? ` for ${conflictDay}` : ""}
            </h2>
            <ul className="space-y-1.5">
              {conflicts.map((conflict) => (
                <li key={conflict.taskId} className="text-xs text-ink/80">
                  <span className="font-bold">{conflict.taskName}</span>
                  {conflict.viaTag ? ` (pulled in by the ${conflict.viaTag} tag)` : ""} is also in{" "}
                  <span className="font-bold">{conflict.slateNames.join(", ")}</span>, which also runs
                  {conflictDay ? ` ${conflictDay}` : " that day"} — each slate will create its own chore.
                </li>
              ))}
            </ul>
            <p className="text-xs text-ink/60">
              Nothing was removed. If you only want one copy, take the task out of one of the slates.
            </p>
          </section>
        )}

        {/* Search Bar */}
        <section>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search tasks by name..."
            className="w-full px-4 py-2.5 rounded-xl border-2 border-ink/15 bg-white font-bold text-ink focus:border-grape focus:outline-none"
          />
        </section>

        {/* Section 1: Available Tasks */}
        <section className="space-y-4">
          <h2 className="font-display text-xl font-bold text-ink">Available Tasks</h2>
          <p className="text-sm text-ink/60">
            Click to add tasks to this slate. Added tasks will appear in the Explicit Tasks list below.
          </p>

          {availableTasks.length === 0 ? (
            searchQuery ? (
              <p className="text-sm text-ink/60">No tasks match &quot;{searchQuery}&quot;.</p>
            ) : (
              <p className="text-sm text-ink/60">All tasks have been added to this slate.</p>
            )
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {availableTasks.map(task => (
                <button
                  key={task.id}
                  onClick={() => onToggleTask(task.id)}
                  className="flex items-start justify-between p-4 bg-white rounded-xl border-2 border-ink/10 hover:border-grape/30 transition-colors text-left"
                >
                  <div>
                    <h3 className="font-display text-lg font-bold text-ink">{task.name}</h3>
                    {task.description && (
                      <p className="text-xs text-ink/60 mt-1 truncate max-w-xs">{task.description}</p>
                    )}
                    <TaskPoints points={task.points} showPoints={showPoints} className="mt-1" />
                  </div>
                  <span className="text-grape text-2xl leading-none">+</span>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Section 2: Explicit Tasks */}
        <Card accent="teal" className="pt-6 space-y-4">
          <h2 className="font-display text-xl font-bold text-ink">Explicit Tasks (must be completed)</h2>
          <p className="text-sm text-ink/60">
            These tasks are always included and must be explicitly marked as complete.
          </p>

          {filteredSelectedTasks.length === 0 ? (
            <p className="text-sm text-ink/60">No explicit tasks selected.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredSelectedTasks.map(task => {
                const override = pointsOverrides[task.id] ?? null;
                const resolved = override ?? task.points;
                const info = slateTaskInfo[task.id];
                return (
                <div key={task.id} className="p-4 bg-white rounded-xl border-2 border-grape/20 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-display text-lg font-bold text-ink">{task.name}</h3>
                      {task.description && (
                        <p className="text-xs text-ink/60 mt-1 truncate max-w-xs">{task.description}</p>
                      )}
                      {showPoints && (
                        <div className="mt-1 flex items-center gap-2">
                          <TaskPoints points={resolved} showPoints={showPoints} />
                          <span className="text-xs text-ink/60">
                            {override === null ? "inherits task points" : "override"}
                          </span>
                        </div>
                      )}
                    </div>
                    <Button variant="ghost" onClick={() => onToggleTask(task.id)}>
                      Remove
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-ink/10 pt-3">
                    <label htmlFor={`override-${task.id}`} className="text-xs font-bold text-ink/60">
                      Points override
                    </label>
                    <input
                      id={`override-${task.id}`}
                      type="number"
                      min={0}
                      step={1}
                      value={override === null ? "" : String(override)}
                      placeholder="Use task points"
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === "") {
                          onChangePointsOverride(task.id, null);
                        } else {
                          const value = Number(raw);
                          if (Number.isFinite(value)) onChangePointsOverride(task.id, value);
                        }
                      }}
                      className="w-28 rounded-lg border-2 border-ink/15 bg-white px-2 py-1 font-bold text-ink focus:border-grape focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => onChangePointsOverride(task.id, null)}
                      className="rounded-lg px-2 py-1 text-xs font-bold text-grape hover:bg-grape/10"
                    >
                      Use task points
                    </button>
                  </div>

                  {info ? (
                    <div className="border-t border-ink/10 pt-3 space-y-1.5">
                      <p className="text-xs font-bold text-ink/60">Per-person adjustment (points)</p>
                      {adjustmentCast.length === 0 ? (
                        <p className="text-xs text-ink/60">
                          No cast yet — add people to this slate in the rotation editor first.
                        </p>
                      ) : (
                        adjustmentCast.map((member) => {
                          const key = `${info.slateTaskId}|${member.userId}`;
                          const value = adjustments[key];
                          return (
                            <div key={member.userId} className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-ink truncate">{member.userName}</span>
                              <div className="flex items-center gap-1">
                                <input
                                  type="number"
                                  step={1}
                                  value={value === null || value === undefined ? "" : String(value)}
                                  placeholder="0"
                                  aria-label={`Adjustment for ${member.userName}`}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    if (raw === "") {
                                      onChangeAdjustment(info.slateTaskId, member.userId, null);
                                    } else {
                                      const value = Number(raw);
                                      if (Number.isFinite(value)) {
                                        onChangeAdjustment(info.slateTaskId, member.userId, value);
                                      }
                                    }
                                  }}
                                  className="w-20 rounded-lg border-2 border-ink/15 bg-white px-2 py-1 text-right font-bold text-ink focus:border-grape focus:outline-none"
                                />
                                <span className="text-xs font-bold text-ink/60">pts</span>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  ) : (
                    <p className="border-t border-ink/10 pt-3 text-xs text-ink/60">
                      Save the slate once to set per-person adjustments for this task.
                    </p>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </Card>

        {/* Section 3: Auto-Include by Tags */}
        <Card accent="sunny" className="pt-6 space-y-4">
          <h2 className="font-display text-xl font-bold text-ink">Auto-Include Tasks by Tag</h2>
          <p className="text-sm text-ink/60 mb-4">
            Select tags to automatically include all tasks with those tags.
            Tasks can be in both explicit and auto-included lists (explicit wins).
          </p>

          {tags.length === 0 ? (
            <p className="text-sm text-ink/60">No tags available.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {tags.map(tag => (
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

          <p className="mt-4 text-sm text-ink/60">
            {autoIncludeTagIds.length === 0
              ? "No tags selected for auto-inclusion."
              : `Tasks with these ${autoIncludeTagIds.length} tag(s) will be automatically included.`}
          </p>
        </Card>

        {/* Section 4: Effective Task List */}
        <Card accent="bubblegum" className="pt-6 space-y-4">
          <h2 className="font-display text-xl font-bold text-ink">Effective Tasks Preview ({getEffectiveTasks().length})</h2>
          <p className="text-sm text-ink/60 mb-4">
            This is the union of explicit tasks and tag-matched tasks — these are the chores that will appear in the slate.
          </p>

          {getEffectiveTasks().length === 0 ? (
            <p className="text-sm text-ink/60">No tasks will be included. Add some tasks or select tags above.</p>
          ) : (
            <div className="space-y-2 max-h-96 overflow-y-auto pr-2">
              {getEffectiveTasks().map(task => {
                const isExplicit = explicitTaskIds.includes(task.id);
                return (
                  <div key={task.id} className="flex items-center justify-between p-3 bg-white rounded-xl">
                    <div>
                      <h3 className="font-display text-lg font-bold text-ink">{task.name}</h3>
                      <TaskPoints points={task.points} showPoints={showPoints} className="mt-1" />
                      {isExplicit && (
                        <Badge status="info" className="ml-2 text-xs">explicit</Badge>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        {/* Action Buttons */}
        <section className="flex gap-4 pt-4 border-t border-ink/10">
          <Button variant="primary" onClick={onSave}>
            {stayOpen ? "Save Again" : "Save Slate Configuration"}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            {stayOpen ? "Done" : "Cancel"}
          </Button>
        </section>
    </Card>
  );
}
