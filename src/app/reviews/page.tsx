"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { PageShell, Card, Badge, EmptyState, PageLoader } from "@/components/ui";
import { Button } from "@/components/ui";
import { error } from "@/lib/logger";
import {
  isRequester,
  rejectActionLabel,
  takeoverDeadlineLabel,
} from "@/lib/reviewCopy";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";

/**
 * The flat camelCase row `GET /api/reviews` sends. `requestedByName` is the
 * asker; `reviewerName` is the decider (`null` while the row is pending).
 */
interface ReviewItem {
  id: string;
  jobId: string;
  jobName: string | null;
  jobStatus: string | null;
  jobAssignedTo: string | null;
  kind: "completion" | "takeover";
  status: "pending" | "approved" | "rejected" | "cancelled" | "expired";
  notes: string | null;
  requestedBy: string | null;
  requestedByName: string | null;
  reviewerId: string | null;
  reviewerName: string | null;
  fromAssignee: string | null;
  toAssignee: string | null;
  decisionSource: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
}

interface Session {
  userId: string;
  canAuthor: boolean;
  canApprove: boolean;
}

const KIND_TABS = [
  { value: "", label: "All" },
  { value: "completion", label: "Completions" },
  { value: "takeover", label: "Takeovers" },
] as const;

const STATUS_FILTERS = ["pending", "approved", "rejected", "cancelled", "expired"] as const;

/** Review statuses are not job statuses; these are the neutral tones only. */
function statusTone(status: ReviewItem["status"]): "warning" | "success" | "error" | "neutral" | "lost" {
  switch (status) {
    case "pending":
      return "warning";
    case "approved":
      return "success";
    case "rejected":
      return "error";
    case "cancelled":
      return "neutral";
    case "expired":
      return "lost";
  }
}

/** One calendar date for the row; the queue is not a scheduling surface. */
function displayDate(value: string | null): string {
  if (!value) return "";
  return new Date(value).toLocaleDateString();
}

export default function ReviewQueuePage() {
  const authChecked = useAuthRedirect();
  const [me, setMe] = useState<Session | null>(null);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<(typeof STATUS_FILTERS)[number]>("pending");
  const [kindFilter, setKindFilter] = useState("");
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Review Queue";
    fetch("/api/auth/me", { credentials: "include" })
      .then(async (res) => {
        const data = res.ok ? await res.json() : {};
        setMe({
          userId: data.user?.id || "",
          canAuthor: Boolean(data.canAuthor),
          canApprove: Boolean(data.canApprove),
        });
      })
      .catch(() => setMe({ userId: "", canAuthor: false, canApprove: false }));
  }, []);

  useEffect(() => {
    if (me) fetchReviews();
    // fetchReviews closes over the filters and `me`, the real triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, kindFilter, statusFilter]);

  async function fetchReviews() {
    try {
      const params = new URLSearchParams({ status: statusFilter });
      if (kindFilter) params.set("kind", kindFilter);
      const res = await fetch(`/api/reviews?${params.toString()}`, { credentials: "include" });

      if (res.status === 403) {
        setForbidden(true);
        setReviews([]);
        return;
      }
      setForbidden(false);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setLoadError(data.error || "Failed to fetch the review queue.");
        return;
      }
      setLoadError(null);
      setReviews(await res.json());
    } catch (err) {
      error({ err }, "Fetch reviews failed");
      setLoadError("Failed to fetch the review queue.");
    } finally {
      setLoading(false);
    }
  }

  async function decide(reviewId: string, status: "approved" | "rejected", note?: string) {
    setBusyId(reviewId);
    setActionError(null);
    try {
      const res = await fetch(`/api/reviews/${reviewId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, ...(note?.trim() ? { notes: note.trim() } : {}) }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setActionError(data.error || "Failed to update this review.");
        // A 409 means somebody else decided first; the queue is stale either way.
        if (res.status === 409) await fetchReviews();
        return;
      }

      setRejectingId(null);
      setNotes("");
      await fetchReviews();
    } catch (err) {
      error({ err }, "Review action failed");
      setActionError("Failed to update this review.");
    } finally {
      setBusyId(null);
    }
  }

  async function withdraw(reviewId: string) {
    setBusyId(reviewId);
    setActionError(null);
    try {
      const res = await fetch(`/api/reviews/${reviewId}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(data.error || "Failed to withdraw this request.");
        if (res.status === 409) await fetchReviews();
        return;
      }
      setRejectingId(null);
      setNotes("");
      await fetchReviews();
    } catch (err) {
      error({ err }, "Withdraw failed");
      setActionError("Failed to withdraw this request.");
    } finally {
      setBusyId(null);
    }
  }

  if (!authChecked) return <PageShell><PageLoader label="Checking authentication..." /></PageShell>;
  if (loading) return <PageLoader label="Loading review queue..." />;

  if (forbidden) {
    return (
      <PageShell>
        <EmptyState
          icon={<span className="text-2xl">🔒</span>}
          title="Not available"
          message="The review queue is for parents and helpers."
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <Card accent="coral" className="space-y-6">
        <div className="space-y-4">
          <h1 className="font-display text-3xl font-bold text-ink">Review Queue</h1>

          {/* Kind tabs: one queue, two proposals (O1). */}
          <div className="flex gap-2" role="tablist" aria-label="Review kind">
            {KIND_TABS.map((tab) => (
              <button
                key={tab.value || "all"}
                role="tab"
                aria-selected={kindFilter === tab.value}
                onClick={() => setKindFilter(tab.value)}
                className={`px-3 py-1 rounded-full text-sm font-bold transition-colors ${
                  kindFilter === tab.value
                    ? "bg-coral text-white"
                    : "bg-cream border-2 border-ink/15 hover:border-coral/40 text-ink/70"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Status filters, including the two outcomes that are not a decision. */}
          <div className="flex flex-wrap gap-2">
            {STATUS_FILTERS.map((status) => (
              <button
                key={status}
                onClick={() => setStatusFilter(status)}
                className={`px-3 py-1 rounded-full text-sm font-bold transition-colors ${
                  statusFilter === status
                    ? "bg-grape text-white"
                    : "bg-cream border-2 border-ink/15 hover:border-grape/40 text-ink/70"
                }`}
              >
                {status.charAt(0).toUpperCase() + status.slice(1)}
              </button>
            ))}
          </div>
        </div>

        {actionError && <p className="text-sm text-coral font-medium">{actionError}</p>}
        {loadError && <p className="text-sm text-coral font-medium">{loadError}</p>}

        {reviews.length === 0 ? (
          <EmptyState
            icon={<span className="text-2xl">✓</span>}
            title="Nothing here"
            message="No reviews match this filter."
          />
        ) : (
          <div className="space-y-4">
            {reviews.map((review) => {
              // A completion is decided by an adult approver who is not the
              // person who submitted it; a takeover is authoring (`canAuthor`).
              // The owner's release lives on the job page, never here.
              const canDecide =
                review.kind === "completion"
                  ? me?.canApprove === true && review.jobAssignedTo !== me?.userId
                  : me?.canAuthor === true;
              const canWithdraw = isRequester(review.requestedBy, me?.userId);
              const pending = review.status === "pending";

              return (
                <Card key={review.id} accent="sunny" className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="font-display text-lg font-bold text-ink">
                        {review.jobName || "Unknown Job"}
                      </h3>
                      <p className="text-sm text-ink/60">
                        Asked by {review.requestedByName || "Someone"} •{" "}
                        {displayDate(review.createdAt)}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <span className="rounded-full bg-cream px-3 py-1 text-xs font-bold text-ink/70">
                        {review.kind === "takeover" ? "Takeover" : "Completion"}
                      </span>
                      <Badge status={statusTone(review.status)}>{review.status}</Badge>
                    </div>
                  </div>

                  {review.kind === "takeover" && review.expiresAt && (
                    <p className="text-xs text-ink/50">
                      {takeoverDeadlineLabel(review.status)} {displayDate(review.expiresAt)}
                    </p>
                  )}

                  {review.decidedAt && (
                    <p className="text-xs text-ink/50">
                      Decided by {review.reviewerName || "the system"} •{" "}
                      {displayDate(review.decidedAt)}
                    </p>
                  )}

                  {review.notes && (
                    <p className="text-sm text-ink/70 italic bg-cream p-3 rounded-xl">
                      &quot;{review.notes}&quot;
                    </p>
                  )}

                  {pending && rejectingId === review.id ? (
                    <div className="space-y-2 pt-2 border-t border-ink/10">
                      <textarea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder={
                          review.kind === "takeover"
                            ? "Why decline this request? (optional, recorded in history)"
                            : "Why is this going back? (optional, recorded in history)"
                        }
                        className="w-full px-4 py-2 rounded-xl border-2 border-ink/15 bg-white focus:border-grape focus:outline-none font-bold text-ink"
                        rows={3}
                      />
                      <div className="flex gap-2">
                        <Button
                          variant="warning"
                          disabled={busyId === review.id}
                          onClick={() => decide(review.id, "rejected", notes)}
                        >
                          {rejectActionLabel(review.kind)}
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() => {
                            setRejectingId(null);
                            setNotes("");
                          }}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2 pt-2">
                      {pending && canDecide && (
                        <>
                          <Button
                            variant="success"
                            disabled={busyId === review.id}
                            onClick={() => decide(review.id, "approved")}
                          >
                            Approve
                          </Button>
                          <Button
                            variant="warning"
                            disabled={busyId === review.id}
                            onClick={() => {
                              setRejectingId(review.id);
                              setNotes("");
                            }}
                          >
                            Reject
                          </Button>
                        </>
                      )}
                      {pending && canWithdraw && (
                        <Button
                          variant="ghost"
                          disabled={busyId === review.id}
                          onClick={() => withdraw(review.id)}
                        >
                          Withdraw
                        </Button>
                      )}
                      <Link
                        href={`/jobs/${review.jobId}`}
                        className="px-4 py-2 rounded-full font-bold border-2 border-ink/15 hover:border-grape/40 transition-colors text-ink"
                      >
                        View Job
                      </Link>
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </Card>
    </PageShell>
  );
}
