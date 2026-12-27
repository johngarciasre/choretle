"use client";

import { useEffect } from "react";
import { Repeat } from "lucide-react";
import { PageShell, PageHeader, Card, EmptyState, Button } from "@/components/ui";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";

export default function SwapMeetPage() {
  const authChecked = useAuthRedirect();

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Swap Meet";
  }, []);

  return (
    <PageShell mode="command">
      <PageHeader
        title="Swap Meet"
        subtitle="Cross-household schedule swaps are planned for a later release."
      />
      <Card variant="command" className="p-8">
        <EmptyState
          icon={<Repeat className="size-8" />}
          title="Swap Meet is not enabled yet"
          message={
            authChecked
              ? "Manage who takes which chores in Rotations, or ask to take over an open chore from the board."
              : "Manage who takes which chores in Rotations, or ask to take over an open chore from the board."
          }
          action={
            <Button variant="accent" href="/rotations">
              Go to Rotations
            </Button>
          }
        />
      </Card>
    </PageShell>
  );
}
