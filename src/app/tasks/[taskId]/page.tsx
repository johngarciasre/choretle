"use client";

import { useState, useEffect, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  PageShell,
  Card,
  Badge,
  EmptyState,
  PageLoader,
  TagPill,
  Button,
  Input,
  Textarea,
  FormField,
  Modal,
  ConfirmDialog,
  useToast,
} from "@/components/ui";
import { ScheduleEditor } from "@/components/ScheduleEditor";
import { Trash2, Edit } from "lucide-react";
import { error } from "@/lib/logger";
import { formatPoints, isNoPoints, shouldShowPointsBadge } from "@/lib/points/display";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import type { Schedule } from "@/lib/schedule";

interface Task {
  id: string;
  name: string;
  description: string;
  points: number | null;
  icon?: string;
  archtype?: string;
  isActive?: boolean;
  verifyRequired?: boolean;
  schedule?: string | null;
  tagIds?: string[];
}

interface Tag {
  id: string;
  name: string;
  color?: string;
}

interface Subtask {
  id: string;
  name: string;
  points: number;
  order: number;
}

interface TaskFormData {
  name: string;
  description: string;
  points: number | null;
  verifyRequired: boolean;
  tagIds: string[];
  schedule: Schedule | null;
}

export default function TaskPage() {
  const authChecked = useAuthRedirect();
  const params = useParams<{ taskId: string }>();
  const router = useRouter();
  const { showToast } = useToast();
  const taskId = typeof params?.taskId === "string" ? params.taskId : "";

  const [task, setTask] = useState<Task | null>(null);
  const [tags, setTags] = useState<Tag[]>([]);
  const [subtasks, setSubtasks] = useState<Subtask[]>([]);
  const [householdId, setHouseholdId] = useState("");
  const [canAuthor, setCanAuthor] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [formData, setFormData] = useState<TaskFormData>({
    name: "",
    description: "",
    points: null,
    verifyRequired: false,
    tagIds: [],
    schedule: null,
  });

  const [newSubtaskName, setNewSubtaskName] = useState("");
  const [newSubtaskPoints, setNewSubtaskPoints] = useState(0);
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [showPoints, setShowPoints] = useState(true);

  useEffect(() => {
    if (!taskId) {
      setLoading(false);
      return;
    }
    if (typeof window !== "undefined") document.title = "Choretle - Task Details";
    let cancelled = false;
    setLoading(true);

    (async () => {
      try {
        const authRes = await fetch("/api/auth/me", { credentials: "include" });
        if (!authRes.ok) throw new Error("Not authenticated");
        const auth = await authRes.json();
        const hid = auth.householdId;
        if (!hid) throw new Error("No household ID");
        if (cancelled) return;
        setHouseholdId(hid);
        setShowPoints(Boolean(auth.pointsEnabled));
        setCanAuthor(Boolean(auth.canAuthor));

        const [taskRes, tagsRes, subtasksRes] = await Promise.all([
          fetch(`/api/tasks/${taskId}?householdId=${hid}`, { credentials: "include" }),
          fetch(`/api/tags?householdId=${hid}`, { credentials: "include" }),
          fetch(`/api/tasks/subtasks?taskId=${taskId}&householdId=${hid}`, {
            credentials: "include",
          }),
        ]);
        if (cancelled) return;
        if (taskRes.ok) setTask(await taskRes.json());
        else setTask(null);
        if (tagsRes.ok) setTags((await tagsRes.json()) || []);
        if (subtasksRes.ok) setSubtasks((await subtasksRes.json()) || []);
      } catch (err) {
        error({ err }, "Fetch task details failed");
        if (!cancelled) setTask(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [taskId]);

  function openEditModal() {
    if (!task) return;
    let parsedSchedule: Schedule | null = null;
    if (task.schedule) {
      try {
        parsedSchedule = JSON.parse(task.schedule);
      } catch {
        // ignore invalid schedule JSON
      }
    }
    setFormData({
      name: task.name,
      description: task.description ?? "",
      points: task.points,
      verifyRequired: task.verifyRequired || false,
      tagIds: task.tagIds || [],
      schedule: parsedSchedule,
    });
    setEditError(null);
    setShowEditModal(true);
  }

  const handleScheduleChange = useCallback((schedule: Schedule) => {
    setFormData((prev) => ({ ...prev, schedule }));
  }, []);

  async function handleUpdateTask() {
    if (!task || !taskId || saving) return;
    setSaving(true);
    setEditError(null);

    try {
      const res = await fetch(`/api/tasks/${taskId}?householdId=${householdId}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: task.id,
          name: formData.name.trim(),
          description: formData.description,
          points: formData.points,
          verifyRequired: formData.verifyRequired,
          tagIds: formData.tagIds,
          schedule: formData.schedule,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to update task");
      }

      const updated = await res.json();
      setTask(updated);
      setShowEditModal(false);
      showToast("Task updated.", "success");
    } catch (err) {
      error({ err }, "Update task failed");
      const msg = err instanceof Error ? err.message : "Failed to save changes";
      setEditError(msg);
      showToast(msg, "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteTask() {
    if (!task || !taskId || deleting) return;
    setDeleting(true);

    try {
      const res = await fetch(`/api/tasks/${taskId}?householdId=${householdId}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to delete task");
      }
      showToast("Task deleted.", "info");
      router.push("/tasks");
    } catch (err) {
      error({ err }, "Delete task failed");
      showToast(err instanceof Error ? err.message : "Failed to delete task", "error");
      setDeleting(false);
      setShowDeleteConfirm(false);
    }
  }

  async function handleAddSubtask() {
    if (!taskId || !newSubtaskName.trim() || addingSubtask) return;
    setAddingSubtask(true);

    try {
      const res = await fetch(`/api/tasks/subtasks?householdId=${householdId}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskId,
          name: newSubtaskName.trim(),
          points: newSubtaskPoints,
        }),
      });

      if (!res.ok) throw new Error("Failed to add subtask");

      const added = await res.json();
      setSubtasks((prev) => [...prev, added]);
      setNewSubtaskName("");
      setNewSubtaskPoints(0);
      showToast("Subtask added.", "success");
    } catch (err) {
      error({ err }, "Add subtask failed");
      showToast("Failed to add subtask.", "error");
    } finally {
      setAddingSubtask(false);
    }
  }

  async function handleDeleteSubtask(subtaskId: string) {
    try {
      const res = await fetch(`/api/tasks/subtasks/${subtaskId}?householdId=${householdId}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to delete subtask");
      setSubtasks((prev) => prev.filter((s) => s.id !== subtaskId));
      showToast("Subtask removed.", "info");
    } catch (err) {
      error({ err }, "Delete subtask failed");
      showToast("Failed to delete subtask.", "error");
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
        <PageLoader label="Loading task..." />
      </PageShell>
    );
  }
  if (!task) {
    return (
      <PageShell mode="command">
        <Card variant="command">
          <EmptyState
            icon={<span className="text-2xl">📋</span>}
            title="Task not found"
            message="The task you're looking for doesn't exist."
            action={
              <Button variant="ghost" href="/tasks">
                Back to Tasks
              </Button>
            }
          />
        </Card>
      </PageShell>
    );
  }

  return (
    <PageShell mode="command">
      <div className="space-y-6">
        <Card variant="command" accent="coral" className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink">{task.name}</h1>
            {canAuthor && (
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={openEditModal} icon={<Edit size={16} />}>
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowDeleteConfirm(true)}
                  icon={<Trash2 size={16} />}
                >
                  Delete
                </Button>
              </div>
            )}
          </div>

          {task.description && <p className="text-ink-muted">{task.description}</p>}

          <div className="flex flex-wrap items-center gap-3">
            {showPoints && isNoPoints(task.points) ? (
              <span className="text-sm text-ink-muted">{formatPoints(task.points)}</span>
            ) : showPoints && shouldShowPointsBadge(task.points) ? (
              <Badge status="points">{formatPoints(task.points)}</Badge>
            ) : null}
            {task.archtype && <Badge status="neutral">{task.archtype}</Badge>}
            {(task.tagIds || []).map((tagId) => {
              const tag = tags.find((t) => t.id === tagId);
              return tag ? (
                <Badge key={tag.id} status="neutral">
                  {tag.name}
                </Badge>
              ) : null;
            })}
          </div>
        </Card>

        <Card variant="command" accent="teal" className="space-y-4">
          <h2 className="font-display text-lg font-bold text-ink">
            Subtasks ({subtasks.length})
          </h2>

          {subtasks.length === 0 ? (
            <p className="text-sm text-ink-muted">No subtasks yet.</p>
          ) : (
            <ul className="space-y-2">
              {subtasks.map((subtask) => (
                <li
                  key={subtask.id}
                  className="flex items-center justify-between p-3 bg-alabaster rounded-xl border border-ink/10"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="size-2 rounded-full bg-grape shrink-0" aria-hidden="true" />
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="font-medium text-ink truncate">{subtask.name}</span>
                      {showPoints && subtask.points > 0 && (
                        <Badge status="points">{subtask.points} pts</Badge>
                      )}
                    </div>
                  </div>
                  {canAuthor && (
                    <button
                      type="button"
                      aria-label={`Delete subtask ${subtask.name}`}
                      onClick={() => handleDeleteSubtask(subtask.id)}
                      className="size-9 rounded-lg inline-flex items-center justify-center text-coral-ink hover:bg-coral-soft transition-colors text-sm font-bold"
                    >
                      ✕
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {canAuthor && (
            <div className="pt-3 border-t border-ink/10">
              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <Input
                  type="text"
                  value={newSubtaskName}
                  onChange={(e) => setNewSubtaskName(e.target.value)}
                  placeholder="New subtask name..."
                  onKeyDown={(e) => e.key === "Enter" && handleAddSubtask()}
                  className="flex-1 min-w-44"
                />
                <Input
                  type="number"
                  value={newSubtaskPoints}
                  onChange={(e) => setNewSubtaskPoints(parseInt(e.target.value, 10) || 0)}
                  placeholder="Pts"
                  aria-label="Subtask points"
                  className="w-20 shrink-0"
                />
                <Button
                  variant="accent"
                  onClick={handleAddSubtask}
                  disabled={!newSubtaskName.trim() || addingSubtask}
                >
                  {addingSubtask ? "Adding..." : "Add"}
                </Button>
              </div>
            </div>
          )}
        </Card>

        <div className="flex justify-end">
          <Button variant="ghost" href="/tasks">
            Back to Tasks
          </Button>
        </div>
      </div>

      <Modal open={showEditModal} onClose={() => setShowEditModal(false)} title="Edit Task">
        <div className="space-y-3">
          <FormField label="Task Name *" htmlFor="task-name">
            <Input
              id="task-name"
              type="text"
              value={formData.name}
              onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
            />
          </FormField>

          <FormField label="Description" htmlFor="task-desc">
            <Textarea
              id="task-desc"
              value={formData.description}
              onChange={(e) => setFormData((prev) => ({ ...prev, description: e.target.value }))}
              placeholder="Describe what needs to be done..."
              rows={3}
            />
          </FormField>

          <FormField
            label="Points"
            htmlFor="task-points"
            helperText="Leave blank for a task worth no points."
          >
            <Input
              id="task-points"
              type="number"
              min={0}
              value={formData.points ?? ""}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === "") {
                  setFormData((prev) => ({ ...prev, points: null }));
                } else {
                  const value = Number(raw);
                  if (Number.isFinite(value)) setFormData((prev) => ({ ...prev, points: value }));
                }
              }}
              placeholder="No points"
            />
          </FormField>

          <div className="space-y-1.5">
            <span className="block text-sm font-bold text-ink">Tags</span>
            {tags.length === 0 ? (
              <p className="text-sm text-ink-muted">No tags available.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {tags.map((tag) => (
                  <TagPill
                    key={tag.id}
                    active={formData.tagIds.includes(tag.id)}
                    onClick={() => {
                      const newTagIds = formData.tagIds.includes(tag.id)
                        ? formData.tagIds.filter((id) => id !== tag.id)
                        : [...formData.tagIds, tag.id];
                      setFormData((prev) => ({ ...prev, tagIds: newTagIds }));
                    }}
                  >
                    {tag.name}
                  </TagPill>
                ))}
              </div>
            )}
          </div>

          <label htmlFor="task-verify" className="flex items-center gap-2 cursor-pointer">
            <input
              id="task-verify"
              type="checkbox"
              checked={formData.verifyRequired}
              onChange={(e) =>
                setFormData((prev) => ({ ...prev, verifyRequired: e.target.checked }))
              }
              className="size-4 accent-grape"
            />
            <span className="text-sm font-medium text-ink">
              Require verification on completion
            </span>
          </label>

          <ScheduleEditor value={formData.schedule} onChange={handleScheduleChange} />

          {editError && (
            <p role="alert" className="text-sm font-bold text-coral-ink">
              {editError}
            </p>
          )}

          <div className="flex gap-2 pt-2">
            <Button
              variant="accent"
              onClick={handleUpdateTask}
              disabled={!formData.name.trim() || saving}
              className="flex-1"
            >
              {saving ? "Saving..." : "Update Task"}
            </Button>
            <Button variant="ghost" onClick={() => setShowEditModal(false)} disabled={saving}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={showDeleteConfirm}
        title="Delete task?"
        message={`Are you sure you want to delete "${task.name}"?`}
        confirmLabel="Delete"
        destructive
        busy={deleting}
        onConfirm={() => void handleDeleteTask()}
        onCancel={() => setShowDeleteConfirm(false)}
      />
    </PageShell>
  );
}
