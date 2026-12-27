"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { UserCircle } from "lucide-react";
import { PageShell, PageLoader, Card, Button, EmptyState } from "@/components/ui";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";

export default function ProfileIndexPage() {
  const authChecked = useAuthRedirect();
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Profile";
    let cancelled = false;
    async function redirect() {
      try {
        const res = await fetch("/api/auth/me", { credentials: "include" });
        if (!res.ok) throw new Error("Not authenticated");
        const data = await res.json();
        const userId = data.user?.id;
        if (!userId) throw new Error("No user id");
        if (!cancelled) router.replace(`/profile/${userId}`);
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    void redirect();
    return () => {
      cancelled = true;
    };
  }, [router, reloadKey]);

  if (!authChecked) {
    return (
      <PageShell mode="playboard">
        <PageLoader label="Checking authentication..." />
      </PageShell>
    );
  }

  if (failed) {
    return (
      <PageShell mode="playboard">
        <Card variant="playboard" className="mx-auto max-w-md p-8 text-center space-y-4">
          <EmptyState
            icon={<UserCircle size={32} />}
            title="Couldn't open your profile"
            message="Try again, sign in, or head back to your chores."
          />
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              variant="accent"
              onClick={() => {
                setFailed(false);
                setReloadKey((k) => k + 1);
              }}
            >
              Try again
            </Button>
            <Button variant="ghost" href="/jobs">
              Back to Chores
            </Button>
            <Button variant="ghost" href="/auth/signin">
              Sign in
            </Button>
          </div>
        </Card>
      </PageShell>
    );
  }

  return (
    <PageShell mode="playboard">
      <PageLoader label="Opening your profile..." />
    </PageShell>
  );
}
