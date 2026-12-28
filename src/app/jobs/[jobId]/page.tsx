"use client";

import { useState, useEffect, useCallback } from "react";
import { useParams } from "next/navigation";
import {
  PageShell,
  Card,
  Badge,
  EmptyState,
  PageLoader,
  Button,
  Modal,
  Textarea,
  useToast,
} from "@/components/ui";
import PhotoCarousel from "@/components/PhotoCarousel";
import { TakeoverRequestButton } from "@/components/TakeoverRequestButton";
import { error } from "@/lib/logger";
import { statusStyle } from "@/lib/statusColor";
import {
  OWNER_RELEASE_LABEL,
  completionReviewActions,
  isRequester,
  takeoverRequestPrompt,
} from "@/lib/reviewCopy";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { classifyJobLoad, jobLoadCopy, type JobLoadFailure, type JobLoadOutcome } from "@/lib/jobLoadState";
import {
  formatBreakdown,
  formatFee,
  shouldShowPointsBadge,
  type LedgerKind,
} from "@/lib/points/display";

interface PendingReview {
  id: string;
  kind: "completion" | "takeover";
  requestedBy: string | null;
  requestedByName: string | null;
  fromAssignee: string | null;
  toAssignee: string | null;
  expiresAt: string | null;
  status: string;
}

interface LedgerEntry {
  id: string;
  kind: LedgerKind | string;
  points: number;
  cycle: number;
  userId: string | null;
  reviewId: string | null;
  source: string | null;
  note: string | null;
  createdAt: string | null;
}

interface Job {
  id: string;
  name: string;
  description: string;
  points: number;
  status: "todo" | "doing" | "done" | "under_review" | "lost";
  verifyRequired?: boolean;
  reviewedAt?: string;
  assignedTo?: string;
  dueDate?: string;
  completedAt?: string;
  pendingReviews?: PendingReview[];
  pointsBase: number;
  pointsAdjustment: number;
  pointsBonusPct: number;
  completionCycle: number;
  assignedBy: string | null;
  ledger: LedgerEntry[];
}

interface Comment {
  id: string;
  content: string;
  userId: string;
  userName: string;
  createdAt: string;
}

interface HistoryEntry {
  id: string;
  action: string;
  details: string;
  userId: string;
  userName: string;
  createdAt: string;
}

interface SessionInfo {
  householdId: string;
  userId: string;
  canApprove: boolean;
  canAuthor: boolean;
  lastWaiveUncompletionPenalty: boolean;
  showPoints: boolean;
}

interface JobPhoto {
  id: string;
  url: string;
  objectType: string;
  objectId: string;
  createdAt: string;
}

async function fetchSession(): Promise<SessionInfo> {
  const authRes = await fetch("/api/auth/me", { credentials: "include" });
  if (!authRes.ok) {
    const failure = new Error("Not authenticated") as Error & { status?: number };
    failure.status = authRes.status;
    throw failure;
  }
  const authData = await authRes.json();
  const householdId = authData.householdId;
  if (!householdId) throw new Error("No household ID");
  return {
    householdId,
    userId: authData.user?.id || "",
    canApprove: Boolean(authData.canApprove),
    canAuthor: Boolean(authData.canAuthor),
    lastWaiveUncompletionPenalty: Boolean(authData.lastWaiveUncompletionPenalty),
    showPoints: Boolean(authData.pointsEnabled),
  };
}

type JobFetchResult =
  | { ok: true; data: any }
  | { ok: false; failure: JobLoadFailure };

const LOAD_TIMEOUT_MS = 15_000;

async function fetchJob(id: string, householdId?: string): Promise<JobFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOAD_TIMEOUT_MS);
  try {
    const hid = householdId ?? (await fetchSession()).householdId;
    const res = await fetch(`/api/jobs/${id}?householdId=${hid}`, {
      credentials: "include",
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, failure: { status: res.status } };
    return { ok: true, data: await res.json() };
  } catch (err) {
    error({ err }, "Fetch job failed");
    if (controller.signal.aborted) return { ok: false, failure: { timedOut: true } };
    const status = (err as { status?: unknown } | null)?.status;
    if (typeof status === "number") return { ok: false, failure: { status } };
    return { ok: false, failure: { network: true } };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPhotos(objectType: string, objectId: string, householdId?: string): Promise<JobPhoto[]> {
  try {
    const hid = householdId ?? (await fetchSession()).householdId;
    const res = await fetch(`/api/photos?objectType=${objectType}&objectId=${objectId}&householdId=${hid}`, {
      credentials: "include",
    });
    if (!res.ok) throw new Error("Failed to fetch photos");
    return await res.json();
  } catch (err) {
    error({ err }, "Fetch photos failed");
    return [];
  }
}

export default function JobPage() {
  const authChecked = useAuthRedirect();
  const params = useParams<{ jobId: string }>();
  const jobId = typeof params?.jobId === "string" ? params.jobId : "";
  const { showToast } = useToast();

  const [job, setJob] = useState<Job | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [photos, setPhotos] = useState<JobPhoto[]>([]);
  const [householdId, setHouseholdId] = useState("");
  const [canApprove, setCanApprove] = useState(false);
  const [canAuthor, setCanAuthor] = useState(false);
  const [lastWaiveUncompletionPenalty, setLastWaiveUncompletionPenalty] = useState(false);
  const [showPoints, setShowPoints] = useState(true);
  const [userId, setUserId] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadOutcome, setLoadOutcome] = useState<JobLoadOutcome | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [commentText, setCommentText] = useState("");
  const [postingComment, setPostingComment] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [showUncomplete, setShowUncomplete] = useState(false);
  const [uncompleteReason, setUncompleteReason] = useState("");
  const [waivePenalty, setWaivePenalty] = useState(false);
  const [uncompleteError, setUncompleteError] = useState<string | null>(null);
  const [submittingUncomplete, setSubmittingUncomplete] = useState(false);

  useEffect(() => {
    if (!jobId) {
      setLoading(false);
      setLoadOutcome(classifyJobLoad(false, { status: 404 }));
      return;
    }
    if (typeof window !== "undefined") document.title = "Choretle - Job Details";
    let cancelled = false;
    setLoading(true);
    setLoadOutcome(null);

    (async () => {
      try {
        const session = await fetchSession();
        if (cancelled) return;
        setHouseholdId(session.householdId);
        setCanApprove(session.canApprove);
        setCanAuthor(session.canAuthor);
        setLastWaiveUncompletionPenalty(session.lastWaiveUncompletionPenalty);
        setShowPoints(session.showPoints);
        setUserId(session.userId);

        const [result, photoData] = await Promise.all([
          fetchJob(jobId, session.householdId),
          fetchPhotos("job", jobId, session.householdId),
        ]);
        if (cancelled) return;
        if (result.ok) {
          setJob(result.data);
          setComments(result.data.comments || []);
          setHistory(result.data.jobHistory || []);
        } else {
          setJob(null);
        }
        setPhotos(photoData || []);
        setLoadOutcome(classifyJobLoad(result.ok, result.ok ? {} : result.failure));
      } catch (err) {
        if (cancelled) return;
        error({ err }, "Job page load failed unexpectedly");
        const status = (err as { status?: unknown } | null)?.status;
        setLoadOutcome(
          classifyJobLoad(false, typeof status === "number" ? { status } : { network: true }),
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [jobId, reloadKey]);

  const retryLoad = () => {
    setLoading(true);
    setLoadOutcome(null);
    setReloadKey((k) => k + 1);
  };

  const refreshJob = useCallback(async () => {
    if (!jobId) return;
    const freshResult = await fetchJob(jobId, householdId || undefined);
    if (!freshResult.ok) return;
    setJob(freshResult.data);
    setComments(freshResult.data.comments || []);
    setHistory(freshResult.data.jobHistory || []);
  }, [jobId, householdId]);

  const refreshPhotos = useCallback(async () => {
    if (!jobId) return;
    const nextPhotos = await fetchPhotos("job", jobId, householdId || undefined);
    setPhotos(nextPhotos || []);
  }, [jobId, householdId]);

  const handleStatusChange = async (newStatus: string) => {
    if (!job) return;

    try {
      const hid = householdId || (await fetchSession()).householdId;
      const res = await fetch(`/api/jobs/${job.id}?householdId=${hid}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || "Failed to update job");
      }

      await refreshJob();
      showToast(
        newStatus === "done"
          ? "Chore completed!"
          : newStatus === "under_review"
            ? "Sent for review."
            : "Status updated.",
        "success",
      );
    } catch (err) {
      error({ err }, "Failed to update job status");
      showToast(err instanceof Error ? err.message : "Failed to update job status", "error");
    }
  };

  const handleRelease = async (reviewId: string) => {
    if (!job) return;
    setReleasing(true);
    setReleaseError(null);

    try {
      const hid = householdId || (await fetchSession()).householdId;
      const res = await fetch(`/api/reviews/${reviewId}?householdId=${hid}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "approved" }),
      });

      await refreshJob();

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setReleaseError(
          data.error || "This request changed while you were looking; refresh and try again.",
        );
      } else {
        showToast("Chore handed over.", "success");
      }
    } catch (err) {
      error({ err }, "Failed to release job");
      setReleaseError("Failed to release this chore.");
    } finally {
      setReleasing(false);
    }
  };

  const handleReviewDecision = async (
    reviewId: string,
    decision: "approved" | "rejected",
  ) => {
    if (!job) return;
    setReviewError(null);

    try {
      const hid = householdId || (await fetchSession()).householdId;
      const res = await fetch(`/api/reviews/${reviewId}?householdId=${hid}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: decision }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 409) {
        setReviewError(data.error || "Failed to decide this review.");
        return;
      }

      await refreshJob();
      if (!res.ok) {
        setReviewError(data.error || "This review changed while you were looking.");
      } else {
        showToast(decision === "approved" ? "Chore approved!" : "Sent back.", "success");
      }
    } catch (err) {
      error({ err }, "Failed to decide review");
      setReviewError("Failed to decide this review.");
    }
  };

  const handleWithdraw = async (reviewId: string) => {
    if (!job) return;
    setWithdrawing(true);
    setReviewError(null);

    try {
      const hid = householdId || (await fetchSession()).householdId;
      const res = await fetch(`/api/reviews/${reviewId}?householdId=${hid}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));

      await refreshJob();
      if (!res.ok) {
        setReviewError(data.error || "This request changed while you were looking.");
      } else {
        showToast("Request withdrawn.", "info");
      }
    } catch (err) {
      error({ err }, "Failed to withdraw request");
      setReviewError("Failed to withdraw this request.");
    } finally {
      setWithdrawing(false);
    }
  };

  const handleUncomplete = async () => {
    if (!job) return;
    const reason = uncompleteReason.trim();
    if (!reason) {
      setUncompleteError("A reason is required.");
      return;
    }
    setSubmittingUncomplete(true);
    setUncompleteError(null);

    try {
      const res = await fetch(`/api/jobs/${job.id}/uncomplete`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, waivePenalty }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.status === 400) {
        setUncompleteError(data.error || "A reason is required.");
        return;
      }

      await refreshJob();

      if (res.status === 409) {
        setUncompleteError(
          data.error || "This chore changed while you were editing; refresh and try again.",
        );
        setShowUncomplete(false);
        return;
      }
      if (!res.ok) {
        setUncompleteError(data.error || "Failed to un-complete this chore.");
        return;
      }

      setShowUncomplete(false);
      setUncompleteReason("");
      showToast("Chore moved back to Doing.", "info");
      fetchSession()
        .then((s) => setLastWaiveUncompletionPenalty(s.lastWaiveUncompletionPenalty))
        .catch(() => {});
    } catch (err) {
      error({ err }, "Failed to un-complete job");
      setUncompleteError("Failed to un-complete this chore.");
    } finally {
      setSubmittingUncomplete(false);
    }
  };

  const handleAddComment = async () => {
    if (!jobId || !commentText.trim() || postingComment) return;
    setPostingComment(true);

    try {
      const res = await fetch(`/api/jobs/${jobId}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: commentText.trim() }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to add comment");
      }

      setCommentText("");
      await refreshJob();
      showToast("Comment posted.", "success");
    } catch (err) {
      error({ err }, "Add comment failed");
      showToast(err instanceof Error ? err.message : "Failed to add comment", "error");
    } finally {
      setPostingComment(false);
    }
  };

  if (!authChecked) {
    return (
      <PageShell mode="playboard">
        <PageLoader label="Checking authentication..." />
      </PageShell>
    );
  }
  if (loading) {
    return (
      <PageShell mode="playboard">
        <PageLoader label="Loading job..." />
      </PageShell>
    );
  }
  if (!job) {
    const copy = jobLoadCopy(loadOutcome ?? { kind: "not-found" });
    return (
      <PageShell mode="playboard">
        <EmptyState
          icon={<span className="text-2xl">{copy.icon}</span>}
          title={copy.title}
          message={copy.message}
        />
        <div className="flex flex-wrap justify-center gap-3 pt-2">
          {copy.showRetry && (
            <Button variant="grape" onClick={retryLoad}>
              Try again
            </Button>
          )}
          {copy.signIn && (
            <Button variant="grape" href="/auth/signin">
              Sign in
            </Button>
          )}
          <Button variant="ghost" href="/jobs">
            Back to Jobs
          </Button>
        </div>
      </PageShell>
    );
  }

  const pendingTakeover = (job.pendingReviews || []).find((r) => r.kind === "takeover");
  const pendingCompletion = (job.pendingReviews || []).find((r) => r.kind === "completion");
  const canWork = !job.assignedTo || job.assignedTo === userId || canAuthor;

  const ledger = job.ledger ?? [];
  const autoForgiven = ledger.some(
    (row) => row.kind === "forgiveness" && row.source === "auto_forgiveness",
  );

  return (
    <PageShell mode="playboard">
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <Button variant="ghost" size="sm" href="/jobs">
            Back to Jobs
          </Button>
        </div>

        {/* Overview & Photos */}
        <Card variant="playboard" accent="coral" className="space-y-5">
          <section className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink flex-1 min-w-0">
                {job.name}
              </h1>
              <Badge status={job.status}>
                {statusStyle(job.status).label}
              </Badge>
            </div>

            {job.description && (
              <p className="text-ink-muted">{job.description}</p>
            )}

            <div className="flex flex-wrap items-center gap-3">
              {showPoints && shouldShowPointsBadge(job.points) && (
                <Badge status="points">{job.points} pts</Badge>
              )}
              {job.verifyRequired && (
                <Badge status={job.reviewedAt ? "success" : "warning"}>
                  {job.reviewedAt ? "Reviewed" : "Requires Review"}
                </Badge>
              )}
            </div>

            {showPoints && (
              <p className="text-sm text-ink-muted font-medium">
                {formatBreakdown({
                  base: job.pointsBase ?? 0,
                  adjustment: job.pointsAdjustment ?? 0,
                  bonusPct: job.pointsBonusPct ?? 0,
                  points: job.points,
                })}
              </p>
            )}

            {showPoints && ledger.length > 0 && (
              <div className="space-y-1.5 rounded-xl bg-cream p-3 border border-ink/10">
                <h2 className="text-xs font-bold uppercase tracking-wide text-ink-muted">
                  Points activity
                </h2>
                <ul className="space-y-1">
                  {ledger.map((row) => (
                    <li
                      key={row.id}
                      className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm"
                    >
                      <span
                        className={row.points < 0 ? "font-bold text-coral-ink" : "font-bold text-teal-ink"}
                      >
                        {formatFee(row.kind as LedgerKind, row.points)}
                      </span>
                      {row.cycle > 0 && (
                        <span className="text-xs text-ink-muted">cycle {row.cycle}</span>
                      )}
                      {(row.note || row.source) && (
                        <span className="text-xs text-ink-muted">{row.note || row.source}</span>
                      )}
                    </li>
                  ))}
                </ul>
                {autoForgiven && (
                  <p className="text-xs text-ink-muted">
                    The un-completion debit was offset automatically because allowing a negative
                    balance is off for this household.
                  </p>
                )}
              </div>
            )}
          </section>

          <PhotoCarousel
            photos={(photos || []).map((p) => ({ id: p.id, url: p.url, isProbative: false }))}
            objectId={job.id}
            onUploaded={refreshPhotos}
          />
        </Card>

        {/* Status & Actions */}
        <Card variant="playboard" accent="teal" className="space-y-4">
          <h2 className="font-display text-lg font-bold text-ink">Status</h2>
          <div className="flex flex-wrap items-center gap-3">
            {job.status === "todo" && canWork && (
              <>
                <Button variant="grape" onClick={() => handleStatusChange("doing")}>
                  Start
                </Button>
                <Button variant="ghost" href="/jobs">
                  Cancel
                </Button>
              </>
            )}
            {job.status === "todo" && !canWork && (
              <p className="text-sm text-ink-muted font-medium">
                Assigned to someone else. You can ask to take this chore below.
              </p>
            )}
            {job.status === "doing" && canWork && (
              <>
                {job.verifyRequired && !canApprove ? (
                  <Button variant="success" onClick={() => handleStatusChange("under_review")}>
                    Submit for Review
                  </Button>
                ) : (
                  <Button variant="success" onClick={() => handleStatusChange("done")}>
                    Done
                  </Button>
                )}
                <Button variant="grape" onClick={() => handleStatusChange("todo")}>
                  Reset to Todo
                </Button>
              </>
            )}
            {job.status === "doing" && !canWork && (
              <p className="text-sm text-ink-muted font-medium">
                In progress by someone else. You can ask to take this chore below.
              </p>
            )}
            {job.status === "under_review" && (() => {
              const actions = completionReviewActions({
                canApprove,
                userId,
                assignedTo: job.assignedTo,
                pending: pendingCompletion,
              });
              return (
                <>
                  {pendingCompletion && actions.canApprove && (
                    <Button
                      variant="success"
                      onClick={() => handleReviewDecision(pendingCompletion.id, "approved")}
                    >
                      Approve
                    </Button>
                  )}
                  {pendingCompletion && actions.canSendBack && (
                    <Button
                      variant="grape"
                      onClick={() => handleReviewDecision(pendingCompletion.id, "rejected")}
                    >
                      Send Back
                    </Button>
                  )}
                  {pendingCompletion && actions.canWithdraw && (
                    <Button
                      variant="ghost"
                      disabled={withdrawing}
                      onClick={() => handleWithdraw(pendingCompletion.id)}
                    >
                      Withdraw
                    </Button>
                  )}
                  {actions.showWaiting && (
                    <p className="text-sm text-ink-muted font-medium">
                      Waiting for someone to review this chore.
                    </p>
                  )}
                </>
              );
            })()}
            {job.status === "done" && (
              <>
                <Button variant="success" disabled>Completed</Button>
                {canAuthor && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setUncompleteReason("");
                      setUncompleteError(null);
                      setWaivePenalty(lastWaiveUncompletionPenalty);
                      setShowUncomplete(true);
                    }}
                  >
                    Un-complete
                  </Button>
                )}
                {job.verifyRequired && job.reviewedAt && (
                  <span className="text-sm text-teal-ink font-bold flex items-center">
                    ✓ Reviewed on {new Date(job.reviewedAt).toLocaleDateString()}
                  </span>
                )}
              </>
            )}
          </div>

          {job.assignedTo && job.assignedTo !== userId &&
            (job.status === "todo" || job.status === "doing") && !pendingTakeover && (
              <div className="pt-3 border-t border-ink/10">
                <TakeoverRequestButton jobId={job.id} onRequested={refreshJob} />
              </div>
            )}

          {pendingTakeover && (
            <div className="space-y-2 pt-2 border-t border-ink/10">
              <p className="text-sm text-ink-muted font-medium">
                {takeoverRequestPrompt(pendingTakeover.requestedByName)}
              </p>
              <div className="flex flex-wrap gap-2">
                {userId && job.assignedTo === userId &&
                  (job.status === "todo" || job.status === "doing") && (
                  <Button
                    variant="grape"
                    disabled={releasing}
                    onClick={() => handleRelease(pendingTakeover.id)}
                  >
                    {OWNER_RELEASE_LABEL}
                  </Button>
                )}
                {isRequester(pendingTakeover.requestedBy, userId) && (
                  <Button
                    variant="ghost"
                    disabled={withdrawing}
                    onClick={() => handleWithdraw(pendingTakeover.id)}
                  >
                    Withdraw
                  </Button>
                )}
              </div>
            </div>
          )}

          {releaseError && (
            <p role="alert" className="text-sm text-coral-ink font-bold">{releaseError}</p>
          )}
          {reviewError && (
            <p role="alert" className="text-sm text-coral-ink font-bold">{reviewError}</p>
          )}
          {uncompleteError && !showUncomplete && (
            <p role="alert" className="text-sm text-coral-ink font-bold">{uncompleteError}</p>
          )}
        </Card>

        {/* History */}
        <Card variant="playboard" accent="sunny" className="space-y-4">
          <h2 className="font-display text-lg font-bold text-ink">History</h2>
          {history.length === 0 ? (
            <p className="text-sm text-ink-muted">No history yet.</p>
          ) : (
            <ul className="space-y-2">
              {history.map((entry) => (
                <li key={entry.id} className="flex items-center gap-2.5 p-3 bg-cream rounded-xl">
                  <span className="size-2 rounded-full bg-sunny shrink-0" aria-hidden="true" />
                  <div className="flex-1 min-w-0">
                    <span className="text-sm text-ink font-medium">{entry.details}</span>
                    <span className="text-xs text-ink-muted ml-2">
                      by {entry.userName} • {new Date(entry.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Comments */}
        <Card variant="playboard" accent="teal" className="space-y-4">
          <h2 className="font-display text-lg font-bold text-ink">Comments</h2>
          {comments.length > 0 && (
            <div className="space-y-3 pb-2">
              {comments.map((comment) => (
                <div key={comment.id} className="p-3 bg-cream rounded-xl border border-ink/10">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-bold text-ink">{comment.userName}</span>
                    <span className="text-xs text-ink-muted">
                      {new Date(comment.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <p className="text-sm text-ink">{comment.content}</p>
                </div>
              ))}
            </div>
          )}
          <div className="space-y-2">
            <label htmlFor="job-comment-input" className="sr-only">Add a comment</label>
            <Textarea
              id="job-comment-input"
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              placeholder="Add a comment..."
              rows={3}
            />
            <Button
              variant="primary"
              onClick={handleAddComment}
              disabled={!commentText.trim() || postingComment}
            >
              {postingComment ? "Posting..." : "Post Comment"}
            </Button>
          </div>
        </Card>
      </div>

      <Modal
        open={showUncomplete}
        onClose={() => setShowUncomplete(false)}
        title="Un-complete this chore?"
        description="This moves the chore back to Doing in its next cycle and reverses the points it paid. Reversals still happen: the Waive penalty box only skips the extra un-completion penalties."
      >
        <div className="space-y-4">
          <label className="block space-y-1">
            <span className="text-sm font-bold text-ink">Reason (required)</span>
            <Textarea
              value={uncompleteReason}
              onChange={(e) => setUncompleteReason(e.target.value)}
              placeholder="Why is this being un-completed?"
              rows={3}
              required
            />
          </label>
          <label className="flex items-start gap-3 rounded-xl bg-cream p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={waivePenalty}
              onChange={(e) => setWaivePenalty(e.target.checked)}
              className="mt-1 size-4 accent-grape"
            />
            <span>
              <span className="block text-sm font-bold text-ink">Waive penalty</span>
              <span className="block text-xs text-ink-muted">
                Only the extra un-completion penalties are waived. The points this chore
                paid are still reversed.
              </span>
            </span>
          </label>
          {uncompleteError && (
            <p role="alert" className="text-sm text-coral-ink font-bold">{uncompleteError}</p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button
              variant="ghost"
              onClick={() => setShowUncomplete(false)}
              disabled={submittingUncomplete}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleUncomplete}
              disabled={submittingUncomplete}
            >
              {submittingUncomplete ? "Un-completing..." : "Un-complete"}
            </Button>
          </div>
        </div>
      </Modal>
    </PageShell>
  );
}
