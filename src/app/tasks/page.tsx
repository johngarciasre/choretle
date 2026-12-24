"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { PageShell, PageHeader, EmptyState, PageLoader, Card, Badge } from "@/components/ui";
import { TagPill } from "@/components/ui";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { formatPoints, isNoPoints, shouldShowPointsBadge } from "@/lib/points/display";

interface Task {
  id: string;
  name: string;
  description: string;
  points: number | null;
  tagIds?: string[];
}

interface Tag {
  id: string;
  name: string;
  color?: string;
}

async function getHouseholdId(): Promise<string> {
  const res = await fetch("/api/auth/me", { credentials: "include" });
  if (!res.ok) throw new Error("Not authenticated");
  const data = await res.json();
  if (data.authenticated === false) throw new Error("Not authenticated");
  if (!data.householdId) throw new Error(data.authenticated ? "No household ID" : "Not authenticated");
  return data.householdId;
}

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

export default function TasksPage() {
  const authChecked = useAuthRedirect();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [showPoints, setShowPoints] = useState(true);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Tasks";
    fetch("/api/auth/me", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((auth) => {
        if (auth) setShowPoints(Boolean(auth.pointsEnabled));
      })
      .catch(() => {});
    Promise.all([fetchTasks(), fetchTags()]).then(([tasksData, tagsData]) => {
      setTasks(tasksData || []);
      setTags(tagsData || []);
      setLoading(false);
    });
  }, []);

  function toggleTag(tagId: string) {
    setSelectedTagIds(prev =>
      prev.includes(tagId) ? prev.filter(id => id !== tagId) : [...prev, tagId]
    );
  }

  const filteredTasks = selectedTagIds.length === 0
    ? tasks
    : tasks.filter(t => t.tagIds && t.tagIds.some(tid => selectedTagIds.includes(tid)));

  if (!authChecked) return <PageShell><PageLoader label="Checking authentication..." /></PageShell>;
  if (loading) return <PageShell><PageLoader label="Loading tasks..." /></PageShell>;

  return (
    <PageShell>
      <PageHeader
        title="Tasks"
        subtitle="Browse and manage all available tasks for your household"
      />

      <div className="relative space-y-8 pb-16">
        {/* Tag Filter */}
        <section>
          <Card accent="coral" className="p-4">
            <h3 className="font-display text-lg font-bold text-ink mb-4">Filter by Tags</h3>

            {tags.length === 0 ? (
              <p className="text-sm text-ink/60">No tags available.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {tags.map(tag => (
                  <TagPill
                    key={tag.id}
                    active={selectedTagIds.includes(tag.id)}
                    onClick={() => toggleTag(tag.id)}
                  >
                    {tag.name}
                  </TagPill>
                ))}
              </div>
            )}

            {selectedTagIds.length > 0 && (
              <button
                onClick={() => setSelectedTagIds([])}
                className="mt-3 text-sm font-medium text-grape hover:underline"
              >
                Clear filter
              </button>
            )}
          </Card>
        </section>

        {/* Tasks Grid */}
        <section>
          <h2 className="font-display text-xl font-bold text-ink mb-4">
            {selectedTagIds.length > 0
              ? `Tasks (${filteredTasks.length} of ${tasks.length})`
              : "All Tasks"}
          </h2>

          {filteredTasks.length === 0 ? (
            <EmptyState
              icon={<span className="text-2xl">📋</span>}
              title={selectedTagIds.length > 0 ? "No tasks match the selected tags" : "No tasks found"}
              message={selectedTagIds.length > 0 ? "Try selecting different tags" : "Create a task to get started!"}
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredTasks.map((task) => (
                <Link key={task.id} href={`/tasks/${task.id}`} className="block group">
                  <Card accent="teal" className="p-6 space-y-4 hover:brightness-105 transition-all">
                    <h3 className="font-display text-lg font-bold text-ink pr-4">{task.name}</h3>
                    {task.description && (
                      <p className="text-sm text-ink/60 mt-2 line-clamp-2">{task.description}</p>
                    )}

                    <div className="mt-2 flex items-center gap-2">
                      {showPoints && isNoPoints(task.points) ? (
                        <span className="text-sm text-ink/60">{formatPoints(task.points)}</span>
                      ) : showPoints && shouldShowPointsBadge(task.points) ? (
                        <Badge status="points">{formatPoints(task.points)}</Badge>
                      ) : null}
                      {task.tagIds && task.tagIds.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {task.tagIds.map(tagId => {
                            const tag = tags.find(t => t.id === tagId);
                            return tag ? (
                              <span key={tag.id} className="rounded-full px-3 py-1.5 text-sm font-bold bg-white text-ink border-2 border-ink/10">{tag.name}</span>
                            ) : null;
                          })}
                        </div>
                      )}
                    </div>
                  </Card>
                </Link>
              ))}
            </div>
          )}
        </section>

        {/* Create Task Button */}
        <div className="flex justify-end">
          <Link href="/tasks/new" className="px-6 py-2 rounded-full font-bold bg-coral text-white hover:brightness-105 transition-all shadow-md shadow-coral/30 inline-flex items-center gap-2">
            <span>Create Task</span>
          </Link>
        </div>
      </div>
    </PageShell>
  );
}
