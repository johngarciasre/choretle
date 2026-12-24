"use client";

/**
 * Leader-only control for `households.restricted_board_scope` (D13, §3).
 *
 * The setting widens what a PIN / restricted session may read: `'own'` limits it
 * to their own chores and the open pool; `'household'` shares the board. It never
 * widens writes, and it has no effect on adult sessions. The route is
 * `PUT /api/household/[householdId]`, which enforces `canAuthor`.
 */

import { useState } from "react";
import { error } from "@/lib/logger";
import type { BoardScope } from "@/lib/boardScope";

interface Props {
  householdId: string;
  canAuthor: boolean;
  value: BoardScope;
  onSaved?: (scope: BoardScope) => void;
}

export function BoardScopeControl({ householdId, canAuthor, value, onSaved }: Props) {
  const [scope, setScope] = useState<BoardScope>(value);
  const [knownValue, setKnownValue] = useState<BoardScope>(value);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  // HouseholdPage mounts this control while the household fetch is still in
  // flight, so `value` can arrive after mount (e.g. "household" after "own").
  // Adopt the prop whenever it changes, without waiting for a user action.
  if (value !== knownValue) {
    setKnownValue(value);
    setScope(value);
  }

  if (!canAuthor) return null;

  async function handleChange(next: BoardScope) {
    setFailed(false);
    if (next === scope) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/household/${encodeURIComponent(householdId)}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restrictedBoardScope: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Failed to save board scope");
      setScope(next);
      onSaved?.(next);
    } catch (err) {
      error({ err }, "Update board scope failed");
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-1">
      <label htmlFor="board-scope" className="block text-sm font-bold text-ink">
        Restricted board scope
      </label>
      <select
        id="board-scope"
        value={scope}
        disabled={saving}
        onChange={(e) => void handleChange(e.target.value as BoardScope)}
        className="rounded-xl border-2 border-ink/15 bg-white px-4 py-2.5 font-bold text-ink focus:border-coral focus:outline-none"
      >
        <option value="own">Own chores only (PIN sessions)</option>
        <option value="household">Shared household board (read-only for PIN sessions)</option>
      </select>
      <p className="text-xs text-ink/60">
        Widens what picture-code sessions can see; it never lets them change another person&apos;s chores.
      </p>
      {failed && <p className="text-sm font-bold text-coral">Could not save board scope.</p>}
    </div>
  );
}
