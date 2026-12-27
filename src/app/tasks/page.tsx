"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Lock, Plus, Search, AlertCircle } from "lucide-react";
import {
  PageShell,
  PageHeader,
  EmptyState,
  PageLoader,
  Card,
  Badge,
  Button,
  Input,
  TagPill,
} from "@/components/ui";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { formatPoints, isNoPoints, shouldShowPointsBadge } from "@/lib/points/display";
import { scheduleLabel, type Schedule } from "@/lib/schedule";

interface Task {
  id: string;
  name: string;
  description: string | null;
  points: number | null;
  verifyRequired?: boolean;
  verify_required?: boolean | number;
  schedule?: string | null;
  tagIds?: string[];
}

interface Tag {
  id: string;
  name: string;
  color?: string;
}

function parseScheduleLabel(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Schedule;
    return scheduleLabel(parsed) || null;
  } catch {
    return null;
  }
}

export default function TasksPage() {
  const authChecked = useAuthRedirect();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [canAuthor, setCanAuthor] = useState<boolean | null>(null);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [showPoints, setShowPoints] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const authRes = await fetch("/api/auth/me", { credentials: "include" });
      if (!authRes.ok) throw new Error("Not authenticated");
      const auth = await authRes.json();
      setShowPoints(Boolean(auth.pointsEnabled));
      const author = Boolean(auth.canAuthor);
      setCanAuthor(author);
      if (!author) {
        setTasks([]);
        setTags([]);
        return;
      }
      const fid = auth.householdId;
      if (!fid) throw new Error("No household ID");
      const [tasksRes, tagsRes] = await Promise.all([
        fetch(`/api/tasks?householdId=${fid}`, { credentials: "include" }),
        fetch(`/api/tags?householdId=${fid}`, { credentials: "include" }),
      ]);
      if (!tasksRes.ok || !tagsRes.ok) throw new Error("Failed to load tasks");
      setTasks((await tasksRes.json()) || []);
      setTags((await tagsRes.json()) || []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load tasks");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Tasks";
    void loadData();
  }, [loadData]);

  function toggleTag(tagId: string) {
    setSelectedTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
    );
  }

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredTasks = tasks.filter((t) => {
    const matchesTag =
      selectedTagIds.length === 0 ||
      (t.tagIds && t.tagIds.some((tid) => selectedTagIds.includes(tid)));
    const matchesSearch =
      !normalizedSearch ||
      t.name.toLowerCase().includes(normalizedSearch) ||
      (t.description || "").toLowerCase().includes(normalizedSearch);
    return matchesTag && matchesSearch;
  });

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
        <PageLoader label="Loading tasks..." />
      </PageShell>
    );
  }

  if (canAuthor === false) {
    return (
      <PageShell mode="command">
        <PageHeader title="Tasks" />
        <Card variant="command">
          <EmptyState
            icon={<Lock className="size-8" />}
            title="Leader access required"
            message="Only household leaders can configure tasks."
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

  if (loadError) {
    return (
      <PageShell mode="command">
        <PageHeader title="Tasks" />
        <Card variant="command">
          <EmptyState
            icon={<AlertCircle className="size-8" />}
            title="Couldn't load tasks"
            message={loadError}
            action={
              <Button variant="accent" onClick={() => void loadData()}>
                Try again
              </Button>
            }
          />
        </Card>
      </PageShell>
    );
  }

  return (
    <PageShell mode="command">
      <PageHeader
        title="Tasks"
        subtitle="Browse and manage all household chore templates."
        actions={
          <Button variant="accent" href="/tasks/new" icon={<Plus size={16} />}>
            Create Task
          </Button>
        }
      />

      <div className="space-y-6">
        <Card variant="command" className="p-4 space-y-3">
          <div className="relative">
            <Search
              size={16}
              aria-hidden="true"
              className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted pointer-events-none"
            />
            <Input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tasks..."
              aria-label="Search tasks"
              className="pl-9"
            />
          </div>

          {tags.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {tags.map((tag) => (
                <TagPill
                  key={tag.id}
                  active={selectedTagIds.includes(tag.id)}
                  onClick={() => toggleTag(tag.id)}
                >
                  {tag.name}
                </TagPill>
              ))}
              {selectedTagIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedTagIds([])}
                  className="text-xs font-bold text-grape hover:underline px-2 py-1"
                >
                  Clear filter
                </button>
              )}
            </div>
          )}
        </Card>

        <section>
          <h2 className="font-display text-lg font-bold text-ink mb-3">
            {selectedTagIds.length > 0 || normalizedSearch
              ? `Matching Tasks (${filteredTasks.length} of ${tasks.length})`
              : `All Tasks (${tasks.length})`}
          </h2>

          {filteredTasks.length === 0 ? (
            <Card variant="command">
              <EmptyState
                icon={<span className="text-2xl">📋</span>}
                title={
                  selectedTagIds.length > 0 || normalizedSearch
                    ? "No tasks match your filters"
                    : "No tasks yet"
                }
                message={
                  selectedTagIds.length > 0 || normalizedSearch
                    ? "Try clearing the search or selecting different tags."
                    : "Create a task template to get started."
                }
              />
            </Card>
          ) : (
            <div className="space-y-2">
              {filteredTasks.map((task) => {
                const verifyRequired = Boolean(task.verifyRequired ?? task.verify_required);
                const sched = parseScheduleLabel(task.schedule);
                return (
                  <Link
                    key={task.id}
                    href={`/tasks/${task.id}`}
                    className="block rounded-xl border border-ink/12 bg-white px-4 py-3.5 transition hover:border-grape/50 hover:shadow-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-display text-base font-bold text-ink">
                            {task.name}
                          </h3>
                          {verifyRequired && (
                            <Badge status="warning">Review required</Badge>
                          )}
                        </div>
                        {task.description && (
                          <p className="text-sm text-ink-muted mt-0.5 line-clamp-1">
                            {task.description}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2 mt-1.5">
                          {sched && (
                            <span className="text-xs font-medium text-ink-muted">{sched}</span>
                          )}
                          {(task.tagIds || []).map((tagId) => {
                            const tag = tags.find((t) => t.id === tagId);
                            return tag ? (
                              <Badge key={tag.id} status="neutral">
                                {tag.name}
                              </Badge>
                            ) : null;
                          })}
                        </div>
                      </div>

                      <div className="shrink-0">
                        {showPoints && isNoPoints(task.points) ? (
                          <span className="text-xs font-medium text-ink-muted">
                            {formatPoints(task.points)}
                          </span>
                        ) : showPoints && shouldShowPointsBadge(task.points) ? (
                          <Badge status="points">{formatPoints(task.points)}</Badge>
                        ) : null}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </PageShell>
  );
}
