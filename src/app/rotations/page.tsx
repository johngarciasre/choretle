"use client";

import { useState, useEffect, useCallback } from "react";
import { AlertCircle } from "lucide-react";
import { PageShell, PageHeader, PageLoader, Card, EmptyState, Button } from "@/components/ui";
import RotationBoard from "@/components/RotationBoard";
import type { UserRotation, SlateWithRotations, RotationAssignment } from "@/components/AssignmentCard";
import { error } from "@/lib/logger";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";

interface Household {
  id: string;
  name: string;
}

export default function RotationsPage() {
  const authChecked = useAuthRedirect();
  const [household, setHousehold] = useState<Household | null>(null);
  const [users, setUsers] = useState<UserRotation[]>([]);
  const [slates, setSlates] = useState<SlateWithRotations[]>([]);
  const [showPoints, setShowPoints] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadRotationData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const authRes = await fetch("/api/auth/me", { credentials: "include" });
      if (!authRes.ok) throw new Error("Not authenticated");
      const authData = await authRes.json();
      const householdId = authData.householdId;
      if (!householdId) throw new Error("No household ID");
      setShowPoints(Boolean(authData.pointsEnabled));

      const response = await fetch(`/api/rotations?householdId=${householdId}`, {
        credentials: "include",
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Failed to load rotations");
      }
      const data = await response.json();
      setHousehold(data.household || null);
      setUsers(data.users || []);
      setSlates(data.slates || []);
    } catch (err) {
      error({ err }, "Failed to load rotations");
      setLoadError(err instanceof Error ? err.message : "Failed to load rotations");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authChecked) return;
    if (typeof window !== "undefined") document.title = "Choretle - Rotations";
    void loadRotationData();
  }, [authChecked, loadRotationData]);

  const handleSave = async (assignments: RotationAssignment[], removedIds: string[]) => {
    const authRes = await fetch("/api/auth/me", { credentials: "include" });
    if (!authRes.ok) throw new Error("Not authenticated");
    const authData = await authRes.json();
    const householdId = authData.householdId;

    for (const assignment of assignments) {
      const res = await fetch(`/api/rotations?householdId=${householdId}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(assignment),
      });
      if (!res.ok) throw new Error(`Saving rotation failed: ${res.status}`);
    }

    for (const id of removedIds) {
      const res = await fetch(`/api/rotations/${id}?householdId=${householdId}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`Removing rotation failed: ${res.status}`);
      }
    }

    await loadRotationData();
  };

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
        <PageLoader label="Loading rotations..." />
      </PageShell>
    );
  }

  if (loadError) {
    return (
      <PageShell mode="command">
        <PageHeader title="Rotations" />
        <Card variant="command">
          <EmptyState
            icon={<AlertCircle className="size-8" />}
            title="Couldn't load rotations"
            message={loadError}
            action={
              <Button variant="accent" onClick={() => void loadRotationData()}>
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
        title="Rotations"
        subtitle={`Household: ${household?.name || "No household"} · ${slates.reduce((acc, s) => acc + s.assignments.length, 0)} assignments`}
        actions={
          <span className="text-sm font-bold text-ink-muted">
            {slates.length} {slates.length === 1 ? "slate" : "slates"} configured
          </span>
        }
      />

      <RotationBoard
        householdName={household?.name || ""}
        users={users}
        slates={slates}
        showPoints={showPoints}
        onSave={handleSave}
        onSlatesChange={setSlates}
      />
    </PageShell>
  );
}
