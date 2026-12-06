"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { PageShell, Card, Badge, EmptyState, PageLoader } from "@/components/ui";
import { Button } from "@/components/ui";
import PhotoCarousel from "@/components/PhotoCarousel";
import PhotoUploadModal from "@/components/PhotoUploadModal";
import { error } from "@/lib/logger";
import { statusStyle } from "@/lib/statusColor";
import { OWNER_RELEASE_LABEL, isRequester, takeoverRequestPrompt } from "@/lib/reviewCopy";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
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

const jobId = typeof window !== "undefined" ? new URL(window.location.href).pathname.split("/")[2] : "";

let cachedSession: {
  householdId: string;
  userId: string;
  canApprove: boolean;
  canAuthor: boolean;
  lastWaiveUncompletionPenalty: boolean;
  showPoints: boolean;
} | null = null;

async function getSession(): Promise<{
  householdId: string;
  userId: string;
  canApprove: boolean;
  canAuthor: boolean;
  lastWaiveUncompletionPenalty: boolean;
  showPoints: boolean;
}> {
  if (cachedSession) return cachedSession;
  const authRes = await fetch("/api/auth/me", { credentials: "include" });
  if (!authRes.ok) throw new Error("Not authenticated");
  const authData = await authRes.json();
  const householdId = authData.householdId;
  if (!householdId) throw new Error("No household ID");
  cachedSession = {
    householdId,
    userId: authData.user?.id || "",
    // Authority, resolved by the routes' own predicate (D26). The page must not
    // re-derive "may I decide this?" from the role string.
    canApprove: Boolean(authData.canApprove),
    canAuthor: Boolean(authData.canAuthor),
    // MRU of the Waive penalty box (points-economy plan §2.5).
    lastWaiveUncompletionPenalty: Boolean(authData.lastWaiveUncompletionPenalty),
    // Points-off dark mode (P4b-iii).
    showPoints: Boolean(authData.pointsEnabled),
  };
  return cachedSession;
}

const fetchJob = async () => {
  try {
    const { householdId } = await getSession();
    const res = await fetch(`/api/jobs/${jobId}?householdId=${householdId}`, { credentials: "include" });
    if (!res.ok) throw new Error("Failed to fetch job");
    return await res.json();
  } catch (err) {
    error({ err: err }, "Fetch job failed");
    return null;
  }
};

const fetchPhotos = async (objectType: string, objectId: string) => {
  try {
    const { householdId } = await getSession();
    const res = await fetch(`/api/photos?objectType=${objectType}&objectId=${objectId}&householdId=${householdId}`, { credentials: "include" });
    if (!res.ok) throw new Error("Failed to fetch photos");
    return await res.json();
  } catch (err) {
    error({ err: err }, "Fetch photos failed");
    return [];
  }
};

interface JobPhoto {
  id: string;
  url: string;
  objectType: string;
  objectId: string;
  createdAt: string;
}

export default function JobPage() {
  const authChecked = useAuthRedirect();
  const [job, setJob] = useState<Job | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [photos, setPhotos] = useState<JobPhoto[]>([]);
  const [canApprove, setCanApprove] = useState(false);
  const [canAuthor, setCanAuthor] = useState(false);
  const [lastWaiveUncompletionPenalty, setLastWaiveUncompletionPenalty] = useState(false);
  const [showPoints, setShowPoints] = useState(true);
  const [userId, setUserId] = useState("");
  const [loading, setLoading] = useState(true);
  const [commentText, setCommentText] = useState("");
  const [showUpload, setShowUpload] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  // Un-complete dialog (leader-only, done jobs).
  const [showUncomplete, setShowUncomplete] = useState(false);
  const [uncompleteReason, setUncompleteReason] = useState("");
  const [waivePenalty, setWaivePenalty] = useState(false);
  const [uncompleteError, setUncompleteError] = useState<string | null>(null);
  const [submittingUncomplete, setSubmittingUncomplete] = useState(false);

  useEffect(() => {
    if (!jobId) return;
    if (typeof window !== "undefined") document.title = "Choretle - Job Details";
    getSession().then((s) => {
      setCanApprove(s.canApprove);
      setCanAuthor(s.canAuthor);
      setLastWaiveUncompletionPenalty(s.lastWaiveUncompletionPenalty);
      setShowPoints(s.showPoints);
      setUserId(s.userId);
    }).catch(() => {});
    Promise.all([fetchJob(), fetchPhotos("job", jobId)]).then(([jobData, photoData]) => {
      if (jobData) {
        setJob(jobData);
        setComments(jobData.comments || []);
        setHistory(jobData.jobHistory || []);
      }
      setPhotos(photoData || []);
      setLoading(false);
    });
  }, []);

  const handleStatusChange = async (newStatus: string) => {
    if (!job) return;

    try {
      const { householdId } = await getSession();
      const res = await fetch(`/api/jobs/${job.id}?householdId=${householdId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });

      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || "Failed to update job");
      }

      const updated = await res.json();
      setJob(updated.job);

      if (newStatus === "done") {
        window.location.reload();
      }
    } catch (err) {
      error({ err }, "Failed to update job status");
      alert(err instanceof Error ? err.message : "Failed to update job status");
    }
  };

  // Owner release (O4): consent, not judgement. The decision goes through the
  // shared review endpoint so there is exactly one transition; the page only
  // offers it to the current assignee and never calls it "approve".
  const handleRelease = async (reviewId: string) => {
    if (!job) return;
    setReleasing(true);
    setReleaseError(null);

    try {
      const { householdId } = await getSession();
      const res = await fetch(`/api/reviews/${reviewId}?householdId=${householdId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "approved" }),
      });

      // Whether it worked or somebody else decided first, the server has news:
      // refetch rather than guessing, so a release never moves the card
      // optimistically (O5).
      const fresh = await fetchJob();
      if (fresh) {
        setJob(fresh);
        setComments(fresh.comments || []);
        setHistory(fresh.jobHistory || []);
      }

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setReleaseError(
          data.error || "This request changed while you were looking; refresh and try again.",
        );
      }
    } catch (err) {
      error({ err }, "Failed to release job");
      setReleaseError("Failed to release this chore.");
    } finally {
      setReleasing(false);
    }
  };

  // A completion review is decided through `PUT /api/reviews/[reviewId]`, not
  // through the job's status route: deciding the row and paying the job are one
  // writer's job (O2). The assignee never sees these buttons (plan §10) — the
  // API refuses self-approval as well.
  const handleReviewDecision = async (
    reviewId: string,
    decision: "approved" | "rejected",
  ) => {
    if (!job) return;
    setReviewError(null);

    try {
      const { householdId } = await getSession();
      const res = await fetch(`/api/reviews/${reviewId}?householdId=${householdId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: decision }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 409) {
        setReviewError(data.error || "Failed to decide this review.");
        return;
      }

      // Success or 409: the server has news, so show its current state rather
      // than guessing (the row may already have been decided elsewhere).
      const fresh = await fetchJob();
      if (fresh) {
        setJob(fresh);
        setComments(fresh.comments || []);
        setHistory(fresh.jobHistory || []);
      }
      if (!res.ok) {
        setReviewError(data.error || "This review changed while you were looking.");
      }
    } catch (err) {
      error({ err }, "Failed to decide review");
      setReviewError("Failed to decide this review.");
    }
  };

  // O8: withdrawal is the requester's own lever, for either kind, and it is the
  // only queue action a kid or tablet session can reach — the queue itself is
  // gated to adult approvers. The endpoint is a `cancelled` transition, so the
  // row keeps the record of who asked and took it back.
  const handleWithdraw = async (reviewId: string) => {
    if (!job) return;
    setWithdrawing(true);
    setReviewError(null);

    try {
      const { householdId } = await getSession();
      const res = await fetch(`/api/reviews/${reviewId}?householdId=${householdId}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));

      // Either way the server has news: refetch so a 409 shows the current row.
      const fresh = await fetchJob();
      if (fresh) {
        setJob(fresh);
        setComments(fresh.comments || []);
        setHistory(fresh.jobHistory || []);
      }
      if (!res.ok) {
        setReviewError(data.error || "This request changed while you were looking.");
      }
    } catch (err) {
      error({ err }, "Failed to withdraw request");
      setReviewError("Failed to withdraw this request.");
    } finally {
      setWithdrawing(false);
    }
  };

  // Leader-only un-completion (plan §2.5). The dialog's Waive box starts from
  // this leader's last choice; the POST is the single writer, and a 409 means
  // somebody else changed the job first, so refetch rather than guess.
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

      // 400: the reason is the only input the client can fix here.
      if (res.status === 400) {
        setUncompleteError(data.error || "A reason is required.");
        return;
      }

      // Success or 409: the server has news, so show its current state.
      const fresh = await fetchJob();
      if (fresh) {
        setJob(fresh);
        setComments(fresh.comments || []);
        setHistory(fresh.jobHistory || []);
      }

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
      // The POST just wrote this leader's new MRU. Drop the cache and refetch so
      // a second dialog in the same client session defaults to it; a failure
      // here is harmless and leaves the old default in place.
      cachedSession = null;
      getSession()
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
    if (!jobId || !commentText.trim()) return;

    try {
      await fetch(`/api/jobs/${jobId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: commentText.trim() }),
      });

      setCommentText("");
      window.location.reload();
    } catch (err) {
      error({ err: err }, "Add comment failed");
      alert("Failed to add comment");
    }
  };

  if (!authChecked) return <PageShell><PageLoader label="Checking authentication..." /></PageShell>;
  if (loading) return <PageLoader label="Loading job..." />;
  if (!job) return <EmptyState icon={<span className="text-2xl">📝</span>} title="Job not found" message="The job you're looking for doesn't exist." />;

  // A takeover waiting on a decision. The sentence is for anyone who can read
  // the job; the button is the current assignee's alone. Leaders decide from the
  // queue (P5), so this block has no Approve/Reject.
  const pendingTakeover = (job.pendingReviews || []).find((r) => r.kind === "takeover");
  const pendingCompletion = (job.pendingReviews || []).find((r) => r.kind === "completion");

  // PUT answers with the same snapshot but not the ledger; treat it as empty
  // until the next GET rather than letting a status click blank the page.
  const ledger = job.ledger ?? [];
  const autoForgiven = ledger.some(
    (row) => row.kind === "forgiveness" && row.source === "auto_forgiveness",
  );

  return (
    <PageShell>
      <Card accent="coral" className="space-y-6">
        {/* Job Details */}
        <section className="space-y-4">
          <div className="flex items-center gap-3">
            <h2 className="font-display text-3xl font-bold text-ink flex-1">{job.name}</h2>
            <Badge status={job.status}>
              {statusStyle(job.status).label}
            </Badge>
          </div>
          
          <p className="text-ink/60">{job.description}</p>
          
          <div className="flex flex-wrap items-center gap-4">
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
            <p className="text-sm text-ink/60 font-medium">
              {formatBreakdown({
                base: job.pointsBase ?? 0,
                adjustment: job.pointsAdjustment ?? 0,
                bonusPct: job.pointsBonusPct ?? 0,
                points: job.points,
              })}
            </p>
          )}

          {/* The ledger is the fee/penalty breakdown for a job that has paid or
              been charged. A todo/doing job with no rows shows only the price. */}
          {showPoints && ledger.length > 0 && (
            <div className="space-y-1.5 rounded-xl bg-cream/70 p-3">
              <h3 className="text-xs font-bold uppercase tracking-wide text-ink/50">Points activity</h3>
              <ul className="space-y-1">
                {ledger.map((row) => (
                  <li
                    key={row.id}
                    className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm"
                  >
                    <span
                      className={row.points < 0 ? "font-bold text-coral" : "font-bold text-teal"}
                    >
                      {formatFee(row.kind as LedgerKind, row.points)}
                    </span>
                    {row.cycle > 0 && (
                      <span className="text-xs text-ink/40">cycle {row.cycle}</span>
                    )}
                    {(row.note || row.source) && (
                      <span className="text-xs text-ink/40">{row.note || row.source}</span>
                    )}
                  </li>
                ))}
              </ul>
              {autoForgiven && (
                <p className="text-xs text-ink/50">
                  The un-completion debit was offset automatically because allowing a negative
                  balance is off for this household.
                </p>
              )}
            </div>
          )}
        </section>

        {/* Photo Carousel */}
        <PhotoCarousel
          photos={(photos || []).map((p) => ({ id: p.id, url: p.url, isProbative: false }))}
          objectId={job.id}
        />

        {/* Status Change */}
        <Card accent="teal" className="pt-6 space-y-4">
          <h3 className="font-display text-lg font-bold text-ink">Status</h3>
          <div className="flex flex-wrap gap-3">
            {job.status === "todo" && (
              <>
                <Button variant="grape" onClick={() => handleStatusChange("doing")}>
                  Start
                </Button>
                <Link href="/jobs" className="px-4 py-2 rounded-full font-bold border-2 border-ink/15 hover:bg-grape/5 transition-colors text-ink">
                  Cancel
                </Link>
              </>
            )}
            {job.status === "doing" && (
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
            {job.status === "under_review" && (
              <>
                {canApprove && job.assignedTo !== userId && pendingCompletion ? (
                  <>
                    <Button
                      variant="success"
                      onClick={() => handleReviewDecision(pendingCompletion.id, "approved")}
                    >
                      Approve
                    </Button>
                    <Button
                      variant="grape"
                      onClick={() => handleReviewDecision(pendingCompletion.id, "rejected")}
                    >
                      Send Back
                    </Button>
                  </>
                ) : (
                  <p className="text-sm text-ink/60 font-medium">
                    Waiting for someone to review this chore.
                  </p>
                )}
                {/* O8: the submitter can take their own submission back even
                    from a PIN session, where the adult-gated queue is closed. */}
                {pendingCompletion && isRequester(pendingCompletion.requestedBy, userId) && (
                  <Button
                    variant="ghost"
                    disabled={withdrawing}
                    onClick={() => handleWithdraw(pendingCompletion.id)}
                  >
                    Withdraw
                  </Button>
                )}
              </>
            )}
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
                  <span className="text-sm text-success font-medium flex items-center">
                    ✓ Reviewed on {new Date(job.reviewedAt!).toLocaleDateString()}
                  </span>
                )}
              </>
            )}
          </div>

          {pendingTakeover && (
            <div className="space-y-2">
              <p className="text-sm text-ink/60 font-medium">
                {takeoverRequestPrompt(pendingTakeover.requestedByName)}
              </p>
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
              {/* O8: the asker withdraws their own request. A takeover can be
                  asked from a shared board by a PIN session that cannot read the
                  adult-only queue, so the job page is the only Withdraw it has. */}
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
          )}

          {/* Outside the block above: a 409 refetches and the request is gone,
              so the message has to survive it. */}
          {releaseError && (
            <p className="text-sm text-coral font-medium">{releaseError}</p>
          )}
          {reviewError && (
            <p className="text-sm text-coral font-medium">{reviewError}</p>
          )}
          {uncompleteError && !showUncomplete && (
            <p className="text-sm text-coral font-medium">{uncompleteError}</p>
          )}
        </Card>

        {/* History */}
        <Card accent="sunny" className="pt-6 space-y-4">
          <h3 className="font-display text-lg font-bold text-ink">History</h3>
          {history.length === 0 ? (
            <p className="text-sm text-ink/60">No history yet.</p>
          ) : (
            <ul className="space-y-2">
              {history.map((entry) => (
                <li key={entry.id} className="flex items-center gap-2 p-3 bg-cream rounded-xl">
                  <span className="w-2 h-2 rounded-full bg-sunny flex-shrink-0" />
                  <div className="flex-1">
                    <span className="text-sm text-ink/70">{entry.details}</span>
                    <span className="text-xs text-ink/40 ml-2">by {entry.userName} • {new Date(entry.createdAt).toLocaleDateString()}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Comments Section */}
        <Card accent="teal" className="pt-6 space-y-4">
          <h3 className="font-display text-lg font-bold text-ink">Comments</h3>
          {comments.length > 0 && (
            <div className="space-y-3 pb-3">
              {comments.map((comment) => (
                <div key={comment.id} className="p-3 bg-white rounded-xl">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-medium text-ink">{comment.userName}</span>
                    <span className="text-xs text-ink/40">{new Date(comment.createdAt).toLocaleDateString()}</span>
                  </div>
                  <p className="text-sm text-ink/70">{comment.content}</p>
                </div>
              ))}
            </div>
          )}
          <div className="space-y-2">
            <textarea
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              placeholder="Add a comment..."
              className="w-full px-4 py-2 rounded-xl border-2 border-ink/15 bg-cream focus:border-grape focus:outline-none font-bold text-ink"
              rows={3}
            />
            <Button variant="primary" onClick={handleAddComment}>
              Post Comment
            </Button>
          </div>
        </Card>

        {/* Back Link */}
        <section className="flex justify-end pt-4 border-t border-ink/10">
          <Link href="/jobs" className="px-6 py-2 rounded-full font-bold border-2 border-ink/15 hover:bg-grape/5 transition-colors text-ink">
            Back to Jobs
          </Link>
        </section>
      </Card>

      {showUncomplete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Un-complete this chore"
        >
          <div className="w-full max-w-md rounded-3xl bg-cream p-6 space-y-4">
            <h3 className="font-display text-xl font-bold text-ink">Un-complete this chore?</h3>
            <p className="text-sm text-ink/60">
              This moves the chore back to Doing in its next cycle and reverses the points it
              paid. Reversals still happen: the Waive penalty box only skips the extra
              un-completion penalties.
            </p>
            <label className="block space-y-1">
              <span className="text-sm font-bold text-ink">Reason (required)</span>
              <textarea
                value={uncompleteReason}
                onChange={(e) => setUncompleteReason(e.target.value)}
                placeholder="Why is this being un-completed?"
                className="w-full px-4 py-2 rounded-xl border-2 border-ink/15 bg-white focus:border-grape focus:outline-none text-sm text-ink"
                rows={3}
                required
              />
            </label>
            <label className="flex items-start gap-3 rounded-xl bg-white p-3">
              <input
                type="checkbox"
                checked={waivePenalty}
                onChange={(e) => setWaivePenalty(e.target.checked)}
                className="mt-1"
              />
              <span>
                <span className="block text-sm font-bold text-ink">Waive penalty</span>
                <span className="block text-xs text-ink/50">
                  Only the extra un-completion penalties are waived. The points this chore
                  paid are still reversed.
                </span>
              </span>
            </label>
            {uncompleteError && <p className="text-sm text-coral font-medium">{uncompleteError}</p>}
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
        </div>
      )}

      {showUpload && (
        <PhotoUploadModal
          isOpen={showUpload}
          onClose={() => setShowUpload(false)}
          objectType="job"
          objectId={job.id}
        />
      )}
    </PageShell>
  );
}
