"use client";

/**
 * The per-member boost editor (points-economy plan §2.1, §3).
 *
 * A small integer 0–35 saved on blur. The row is leader-only: a non-author is
 * never shown the control, and the route refuses them even if they post.
 */

import { useEffect, useState } from "react";
import { error } from "@/lib/logger";
import { MAX_BOOST_PCT } from "@/lib/points/score";
import { parseNonNegativeInt } from "@/lib/points/settingsForm";

interface Props {
  userId: string;
  boostPct: number;
  onSaved: (boostPct: number) => void;
}

export function MemberBoostInput({ userId, boostPct, onSaved }: Props) {
  const [value, setValue] = useState(String(boostPct ?? 0));
  const [saving, setSaving] = useState(false);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setValue(String(boostPct ?? 0));
  }, [boostPct]);

  async function commit() {
    const parsed = parseNonNegativeInt(value);
    if (parsed === null || parsed > MAX_BOOST_PCT) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (parsed === boostPct) return;

    setSaving(true);
    try {
      const res = await fetch(`/api/household/members/${userId}/boost`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ boostPct: parsed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Failed to update boost");
      onSaved(parsed);
    } catch (err) {
      error({ err }, "Update member boost failed");
      setValue(String(boostPct ?? 0));
      setInvalid(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex justify-between items-start gap-2">
      <div>
        <label htmlFor={`boost-${userId}`} className="text-ink/60">
          Boost:
        </label>
        <p className="text-sm text-ink/60">Applied to this member&apos;s completed work</p>
      </div>
      <div className="flex items-center gap-1">
        <input
          id={`boost-${userId}`}
          type="number"
          min={0}
          max={MAX_BOOST_PCT}
          step={1}
          value={value}
          disabled={saving}
          onChange={(e) => {
            setValue(e.target.value);
            setInvalid(false);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          className={`w-16 rounded-lg border-2 bg-white px-2 py-1 text-right font-bold text-ink focus:outline-none ${
            invalid ? "border-coral" : "border-ink/15 focus:border-grape"
          }`}
          aria-invalid={invalid}
        />
        <span className="text-sm font-bold text-ink/60">%</span>
      </div>
    </div>
  );
}

export default MemberBoostInput;
