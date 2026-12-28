"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import {
  PageShell,
  PageHeader,
  Card,
  PageLoader,
  TagPill,
  Button,
  Input,
  Textarea,
  FormField,
  Switch,
  EmptyState,
  useToast,
} from "@/components/ui";
import { ScheduleEditor } from "@/components/ScheduleEditor";
import { error } from "@/lib/logger";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import type { Schedule } from "@/lib/schedule";

interface Tag {
  id: string;
  name: string;
  color?: string;
}

export default function NewTaskPage() {
  const authChecked = useAuthRedirect();
  const router = useRouter();
  const { showToast } = useToast();
  const [tags, setTags] = useState<Tag[]>([]);
  const [householdId, setHouseholdId] = useState("");
  const [canAuthor, setCanAuthor] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formData, setFormData] = useState<{
    name: string;
    description: string;
    points: number | null;
    verifyRequired: boolean;
    tagIds: string[];
    schedule: Schedule | null;
  }>({
    name: "",
    description: "",
    points: null,
    verifyRequired: false,
    tagIds: [],
    schedule: null,
  });

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - New Task";
    let cancelled = false;
    (async () => {
      try {
        const authRes = await fetch("/api/auth/me", { credentials: "include" });
        if (!authRes.ok) throw new Error("Not authenticated");
        const auth = await authRes.json();
        const author = Boolean(auth.canAuthor);
        if (cancelled) return;
        setCanAuthor(author);
        if (!author || !auth.householdId) return;
        setHouseholdId(auth.householdId);
        const res = await fetch(`/api/tags?householdId=${auth.householdId}`, {
          credentials: "include",
        });
        if (!cancelled && res.ok) {
          setTags((await res.json()) || []);
        }
      } catch (err) {
        error({ err }, "Load new task page failed");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleScheduleChange = useCallback((schedule: Schedule) => {
    setFormData((prev) => ({ ...prev, schedule }));
  }, []);

  async function handleCreateTask() {
    if (!formData.name.trim() || saving) return;
    setSaving(true);
    setFormError(null);

    try {
      const res = await fetch(`/api/tasks?householdId=${householdId}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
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
        throw new Error(data.error || "Failed to create task");
      }

      const data = await res.json();
      showToast("Task created.", "success");
      router.push(`/tasks/${data.id}`);
    } catch (err) {
      error({ err }, "Create task failed");
      const msg = err instanceof Error ? err.message : "Failed to create task";
      setFormError(msg);
      showToast(msg, "error");
      setSaving(false);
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
        <PageLoader label="Loading..." />
      </PageShell>
    );
  }
  if (canAuthor === false) {
    return (
      <PageShell mode="command">
        <PageHeader title="Create New Task" />
        <Card variant="command">
          <EmptyState
            icon={<Lock className="size-8" />}
            title="Leader access required"
            message="Only household leaders can create tasks."
            action={
              <Button variant="accent" href="/jobs">
                Back to Chores
              </Button>
            }
          />
        </Card>
      </PageShell>
    );
  }

  return (
    <PageShell mode="command">
      <div className="max-w-xl mx-auto space-y-6">
        <PageHeader
          title="Create New Task"
          actions={
            <Button variant="ghost" href="/tasks">
              Back to Tasks
            </Button>
          }
        />

        <Card variant="command" accent="coral" className="space-y-4">
          <FormField label="Task Name *" htmlFor="task-name">
            <Input
              id="task-name"
              type="text"
              value={formData.name}
              onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="e.g., Clean the kitchen"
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
              step={1}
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

          <div className="flex items-start justify-between gap-4 rounded-xl border border-ink/10 bg-ink/[0.02] p-3">
            <div>
              <span className="block text-sm font-bold text-ink">
                Require verification on completion
              </span>
              <p className="text-xs text-ink-muted mt-0.5">
                When enabled, a leader or helper must approve this chore before it counts as done.
              </p>
            </div>
            <Switch
              aria-label="Require verification on completion"
              checked={formData.verifyRequired}
              onCheckedChange={(checked) =>
                setFormData((prev) => ({ ...prev, verifyRequired: checked }))
              }
            />
          </div>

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

          <ScheduleEditor value={formData.schedule} onChange={handleScheduleChange} />

          {formError && (
            <p role="alert" className="text-sm font-bold text-coral-ink">
              {formError}
            </p>
          )}

          <div className="flex gap-3 pt-2">
            <Button
              variant="accent"
              onClick={handleCreateTask}
              disabled={!formData.name.trim() || saving}
              className="flex-1"
            >
              {saving ? "Creating..." : "Create Task"}
            </Button>
            <Button variant="ghost" href="/tasks" disabled={saving}>
              Cancel
            </Button>
          </div>
        </Card>
      </div>
    </PageShell>
  );
}
