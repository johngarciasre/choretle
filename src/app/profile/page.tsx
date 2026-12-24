"use client";

/**
 * `/profile` — resolve the viewer's own id and hand off to `/profile/<id>`.
 *
 * This exists so notification links can use the stable, household-agnostic
 * `/profile` href (see `src/lib/notifications/copy.ts`). No data of its own.
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { PageShell, PageLoader, Card, Button } from "@/components/ui";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";

export default function ProfileIndexPage() {
  const authChecked = useAuthRedirect();
  const router = useRouter();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Profile";
    async function redirect() {
      try {
        const res = await fetch("/api/auth/me", { credentials: "include" });
        if (!res.ok) throw new Error("Not authenticated");
        const data = await res.json();
        const userId = data.user?.id;
        if (!userId) throw new Error("No user id");
        router.replace(`/profile/${userId}`);
      } catch {
        setFailed(true);
      }
    }
    void redirect();
  }, [router]);

  if (!authChecked) {
    return (
      <PageShell>
        <PageLoader label="Checking authentication..." />
      </PageShell>
    );
  }

  if (failed) {
    return (
      <PageShell>
        <Card className="mx-auto max-w-md p-8 text-center space-y-4">
          <h2 className="font-display text-2xl font-bold text-ink">Couldn&apos;t open your profile</h2>
          <p className="text-ink/60">Try signing in again, or head back to the dashboard.</p>
          <Link href="/dashboard">
            <Button variant="ghost">Back to Dashboard</Button>
          </Link>
        </Card>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageLoader label="Opening your profile..." />
    </PageShell>
  );
}
