"use client";

/**
 * The UI caller of `POST /api/jobs/[jobId]/takeover` (O9, §7).
 *
 * Rendered on the job page only when the chore is open, assigned to someone
 * else, and has no pending takeover. The route decides every eligibility rule;
 * a 409 or 400 is surfaced verbatim and the page refetches to show the current
 * state.
 */

import { useState } from "react";
import { error } from "@/lib/logger";
import { Button } from "@/components/ui";

interface Props {
  jobId: string;
  onRequested: () => void | Promise<void>;
}

export function TakeoverRequestButton({ jobId, onRequested }: Props) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function request() {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/takeover`, {
        method: "POST",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFailure(data?.error || "Could not request this chore.");
        await onRequested();
        return;
      }
      await onRequested();
    } catch (err) {
      error({ err }, "Takeover request failed");
      setFailure("Could not request this chore.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void request()}>
        {busy ? "Requesting..." : "Ask to take this chore"}
      </Button>
      {failure && <p className="text-sm font-bold text-coral">{failure}</p>}
    </div>
  );
}
