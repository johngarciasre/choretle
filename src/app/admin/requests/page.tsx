"use client";

/**
 * `/admin/requests` — the admin request-forensics surface (observability P2).
 *
 * Thin client over `GET /api/admin/requests`: the query logic lives in the
 * integration-tested `src/lib/requestForensics.ts`, this page only renders it.
 * The superadmin cookie is httpOnly, so the browser stores it and the fetches
 * below send it with `credentials: "include"`.
 */
import { useEffect, useState } from "react";
import { PageShell, PageHeader, Card, Button, EmptyState } from "@/components/ui";
import { PageLoader } from "@/components/ui/Loading";

interface NamedRef {
  id: string | null;
  name: string | null;
}

interface TickRun {
  runId: string;
  startedAt: string;
  finishedAt: string | null;
  householdsDue: number;
  unitsPlanned: number;
  unitsDone: number;
  unitsFailed: number;
  jobsCreated: number;
  jobsLost: number;
  jobsAutoDone: number;
  error: string | null;
}

interface JobHistoryHit {
  id: string;
  job: NamedRef;
  action: string;
  user: NamedRef;
  household: NamedRef;
  at: string;
}

interface PointsLedgerHit {
  id: string;
  user: NamedRef;
  actor: NamedRef;
  job: NamedRef;
  household: NamedRef;
  kind: string;
  points: number;
  at: string;
}

interface ReviewHit {
  id: string;
  job: NamedRef;
  household: NamedRef;
  reviewer: NamedRef;
  requestedBy: NamedRef;
  kind: string;
  status: string;
  at: string;
}

interface NotificationEventHit {
  id: string;
  type: string;
  actor: NamedRef;
  household: NamedRef;
  at: string;
}

interface NotificationHit {
  id: string;
  eventType: string | null;
  recipient: NamedRef;
  household: NamedRef;
  at: string;
}

interface RequestForensics {
  requestId: string;
  tick: TickRun | null;
  jobHistory: JobHistoryHit[];
  pointsLedger: PointsLedgerHit[];
  reviews: ReviewHit[];
  notificationEvents: NotificationEventHit[];
  notifications: NotificationHit[];
}

interface UserRequestRow {
  requestId: string;
  table: string;
  at: string;
  summary: string;
}

interface UserForensics {
  userId: string;
  requests: UserRequestRow[];
}

function label(ref: NamedRef | null | undefined): string {
  if (!ref) return "—";
  return ref.name || ref.id || "—";
}

function when(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return isNaN(date.getTime()) ? value : date.toLocaleString();
}

function countRows(result: RequestForensics): number {
  return (
    result.jobHistory.length +
    result.pointsLedger.length +
    result.reviews.length +
    result.notificationEvents.length +
    result.notifications.length
  );
}

function TickSummary({ tick }: { tick: TickRun }) {
  return (
    <Card accent="grape" className="p-5 space-y-2 bg-cream">
      <h3 className="font-display text-lg font-bold text-ink">Tick {tick.runId}</h3>
      <p className="text-sm text-ink/70">
        Started {when(tick.startedAt)} · finished {when(tick.finishedAt)}
      </p>
      <p className="text-sm text-ink/70">
        Households {tick.householdsDue} · units {tick.unitsDone}/{tick.unitsPlanned} done ·{" "}
        {tick.unitsFailed} failed
      </p>
      <p className="text-sm text-ink/70">
        Jobs created {tick.jobsCreated} · lost {tick.jobsLost} · auto-done {tick.jobsAutoDone}
      </p>
      {tick.error && <p className="text-sm font-bold text-[#EF476F]">{tick.error}</p>}
    </Card>
  );
}

export default function AdminRequestsPage() {
  const [checking, setChecking] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [requestId, setRequestId] = useState("");
  const [userId, setUserId] = useState("");
  const [requestResult, setRequestResult] = useState<RequestForensics | null>(null);
  const [userResult, setUserResult] = useState<UserForensics | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Request Forensics";
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/superadmin", { credentials: "include" })
      .then((res) => res.json())
      .then((body) => {
        if (!cancelled) setAuthenticated(Boolean(body?.authenticated));
      })
      .catch(() => {
        if (!cancelled) setAuthenticated(false);
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthLoading(true);
    try {
      const res = await fetch("/api/auth/superadmin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ username, password }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Sign-in failed (${res.status})`);
      setAuthenticated(true);
      setPassword("");
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setAuthLoading(false);
    }
  }

  async function runLookup(query: string) {
    setLookupError(null);
    setLookupLoading(true);
    try {
      const res = await fetch(`/api/admin/requests?${query}`, { credentials: "include" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) setAuthenticated(false);
        throw new Error(body.error || `Lookup failed (${res.status})`);
      }
      if (query.startsWith("requestId=")) {
        setRequestResult(body as RequestForensics);
        setUserResult(null);
      } else {
        setUserResult(body as UserForensics);
        setRequestResult(null);
      }
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : "Lookup failed");
    } finally {
      setLookupLoading(false);
    }
  }

  function lookupRequest(e: React.FormEvent) {
    e.preventDefault();
    const id = requestId.trim();
    if (id) runLookup(`requestId=${encodeURIComponent(id)}`);
  }

  function lookupUser(e: React.FormEvent) {
    e.preventDefault();
    const id = userId.trim();
    if (id) runLookup(`userId=${encodeURIComponent(id)}`);
  }

  if (checking) {
    return (
      <PageShell>
        <PageLoader label="Checking superadmin session..." />
      </PageShell>
    );
  }

  if (!authenticated) {
    return (
      <PageShell>
        <PageHeader title="Request forensics" subtitle="Superadmin access only" />
        <Card accent="grape" className="p-5 max-w-md">
          <form onSubmit={handleLogin} className="space-y-4">
            <label className="block text-sm font-bold text-ink">
              Username
              <input
                type="text"
                value={username}
                autoComplete="username"
                onChange={(e) => setUsername(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded border border-stone-400/40 bg-transparent"
              />
            </label>
            <label className="block text-sm font-bold text-ink">
              Password
              <input
                type="password"
                value={password}
                autoComplete="current-password"
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded border border-stone-400/40 bg-transparent"
              />
            </label>
            {authError && <p className="text-sm font-bold text-[#EF476F]">{authError}</p>}
            <Button type="submit" disabled={authLoading}>
              {authLoading ? "Signing in..." : "Sign in"}
            </Button>
          </form>
        </Card>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Request forensics"
        subtitle="Every row a request stamped, and the recent requests a member appears in"
      />
      <main className="space-y-8">
        <Card accent="teal" className="p-5">
          <form onSubmit={lookupRequest} className="flex flex-wrap gap-3 items-end">
            <label className="grow text-sm font-bold text-ink">
              Request id
              <input
                type="text"
                value={requestId}
                placeholder="request UUID or tick:run-<uuid>"
                onChange={(e) => setRequestId(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded border border-stone-400/40 bg-transparent"
              />
            </label>
            <Button type="submit" disabled={lookupLoading || !requestId.trim()}>
              Look up request
            </Button>
          </form>
        </Card>

        <Card accent="sunny" className="p-5">
          <form onSubmit={lookupUser} className="flex flex-wrap gap-3 items-end">
            <label className="grow text-sm font-bold text-ink">
              Member user id
              <input
                type="text"
                value={userId}
                placeholder="user UUID"
                onChange={(e) => setUserId(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded border border-stone-400/40 bg-transparent"
              />
            </label>
            <Button type="submit" variant="ghost" disabled={lookupLoading || !userId.trim()}>
              Reverse lookup
            </Button>
          </form>
        </Card>

        {lookupError && (
          <EmptyState
            icon={<span className="text-2xl">⚠️</span>}
            title="Lookup failed"
            message={lookupError}
          />
        )}

        {lookupLoading && <PageLoader label="Looking up..." />}

        {!lookupLoading && requestResult && (
          <section className="space-y-4">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-display text-xl font-bold text-ink">
                Request {requestResult.requestId}
              </h2>
              <span className="text-sm text-ink/60">{countRows(requestResult)} row(s)</span>
            </div>

            {requestResult.tick && <TickSummary tick={requestResult.tick} />}

            {countRows(requestResult) === 0 && !requestResult.tick && (
              <EmptyState
                icon={<span className="text-2xl">🔍</span>}
                title="No rows"
                message="Nothing in the record tables was stamped by this request id."
              />
            )}

            {requestResult.jobHistory.length > 0 && (
              <Card accent="teal" className="p-4 space-y-2">
                <h3 className="font-bold text-ink">Job history</h3>
                {requestResult.jobHistory.map((row) => (
                  <p key={row.id} className="text-sm text-ink/70">
                    <span className="font-bold text-ink">{row.action}</span> · {label(row.job)} ·{" "}
                    {label(row.user)} · {label(row.household)} · {when(row.at)}
                  </p>
                ))}
              </Card>
            )}

            {requestResult.pointsLedger.length > 0 && (
              <Card accent="sunny" className="p-4 space-y-2">
                <h3 className="font-bold text-ink">Points ledger</h3>
                {requestResult.pointsLedger.map((row) => (
                  <p key={row.id} className="text-sm text-ink/70">
                    <span className="font-bold text-ink">
                      {row.kind} {row.points >= 0 ? "+" : ""}
                      {row.points}
                    </span>{" "}
                    · {label(row.user)} · {label(row.job)} · {label(row.household)} ·{" "}
                    {when(row.at)}
                  </p>
                ))}
              </Card>
            )}

            {requestResult.reviews.length > 0 && (
              <Card accent="grape" className="p-4 space-y-2">
                <h3 className="font-bold text-ink">Reviews</h3>
                {requestResult.reviews.map((row) => (
                  <p key={row.id} className="text-sm text-ink/70">
                    <span className="font-bold text-ink">
                      {row.kind} ({row.status})
                    </span>{" "}
                    · {label(row.job)} · reviewer {label(row.reviewer)} · requested by{" "}
                    {label(row.requestedBy)} · {label(row.household)} · {when(row.at)}
                  </p>
                ))}
              </Card>
            )}

            {requestResult.notificationEvents.length > 0 && (
              <Card accent="coral" className="p-4 space-y-2">
                <h3 className="font-bold text-ink">Notification events</h3>
                {requestResult.notificationEvents.map((row) => (
                  <p key={row.id} className="text-sm text-ink/70">
                    <span className="font-bold text-ink">{row.type}</span> · actor{" "}
                    {label(row.actor)} · {label(row.household)} · {when(row.at)}
                  </p>
                ))}
              </Card>
            )}

            {requestResult.notifications.length > 0 && (
              <Card accent="teal" className="p-4 space-y-2">
                <h3 className="font-bold text-ink">Inbox notifications</h3>
                {requestResult.notifications.map((row) => (
                  <p key={row.id} className="text-sm text-ink/70">
                    <span className="font-bold text-ink">{row.eventType || "notification"}</span>{" "}
                    · to {label(row.recipient)} · {label(row.household)} · {when(row.at)}
                  </p>
                ))}
              </Card>
            )}
          </section>
        )}

        {!lookupLoading && userResult && (
          <section className="space-y-4">
            <h2 className="font-display text-xl font-bold text-ink">
              Member {userResult.userId}
            </h2>
            {userResult.requests.length === 0 ? (
              <EmptyState
                icon={<span className="text-2xl">🔍</span>}
                title="No requests"
                message="This member does not appear in any stamped record row."
              />
            ) : (
              <ul className="space-y-2">
                {userResult.requests.map((row) => (
                  <li key={`${row.table}-${row.requestId}`}>
                    <Card accent="sunny" className="p-4 flex justify-between items-center gap-4 bg-cream">
                      <div className="min-w-0">
                        <p className="font-bold text-ink">{row.summary}</p>
                        <p className="text-sm text-ink/60">
                          {row.table} · {when(row.at)} · {row.requestId}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setRequestId(row.requestId);
                          runLookup(`requestId=${encodeURIComponent(row.requestId)}`);
                        }}
                      >
                        Open
                      </Button>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </main>
    </PageShell>
  );
}
