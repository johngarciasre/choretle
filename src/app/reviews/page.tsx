"use client";

import { useState, useEffect, useCallback } from "react";
import {
  PageShell,
  PageHeader,
  Card,
  Badge,
  EmptyState,
  PageLoader,
  Button,
  Tabs,
  SegmentedControl,
  Textarea,
  useToast,
} from "@/components/ui";
import { error } from "@/lib/logger";
import {
  isRequester,
  rejectActionLabel,
  takeoverDeadlineLabel,
} from "@/lib/reviewCopy";
import { shouldShowPointsBadge } from "@/lib/points/display";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";

interface ReviewItem {
  id: string;
  jobId: string;
  jobName: string | null;
  jobPoints?: number | null;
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
  fromAssigneeName?: string | null;
  toAssignee: string | null;
  toAssigneeName?: string | null;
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
  showPoints: boolean;
}

type KindFilter = "all" | "completion" | "takeover";
type StatusFilter = "pending" | "approved" | "rejected" | "cancelled" | "expired";

const KIND_TABS: Array<{ id: KindFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "completion", label: "Completions" },
  { id: "takeover", label: "Takeovers" },
];

const STATUS_OPTIONS: Array<{ id: StatusFilter; label: string }> = [
  { id: "pending", label: "Pending" },
  { id: "approved", label: "Approved" },
  { id: "rejected", label: "Rejected" },
  { id: "cancelled", label: "Cancelled" },
  { id: "expired", label: "Expired" },
];

function statusTone(
  status: ReviewItem["status"],
): "warning" | "success" | "error" | "neutral" | "lost" {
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

function displayDate(value: string | null): string {
  if (!value) return "";
  return new Date(value).toLocaleDateString();
}

export default function ReviewQueuePage() {
  const authChecked = useAuthRedirect();
  const { showToast } = useToast();
  const [me, setMe] = useState<Session | null>(null);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("pending");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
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
          showPoints: Boolean(data.pointsEnabled),
        });
      })
      .catch(() => setMe({ userId: "", canAuthor: false, canApprove: false, showPoints: true }));
  }, []);

  const fetchReviews = useCallback(async () => {
    try {
      const params = new URLSearchParams({ status: statusFilter });
      if (kindFilter !== "all") params.set("kind", kindFilter);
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
  }, [kindFilter, statusFilter]);

  useEffect(() => {
    if (me) void fetchReviews();
  }, [me, fetchReviews]);

  async function decide(reviewId: string, status: "approved" | "rejected", note?: string) {
    setBusyId(reviewId);
    setActionError(null);
    try {
      const res = await fetch(`/api/reviews/${reviewId}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, ...(note?.trim() ? { notes: note.trim() } : {}) }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setActionError(data.error || "Failed to update this review.");
        if (res.status === 409) await fetchReviews();
        return;
      }

      setRejectingId(null);
      setNotes("");
      showToast(status === "approved" ? "Approved." : "Sent back.", "success");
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
      showToast("Request withdrawn.", "info");
      await fetchReviews();
    } catch (err) {
      error({ err }, "Withdraw failed");
      setActionError("Failed to withdraw this request.");
    } finally {
      setBusyId(null);
    }
  }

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
        <PageLoader label="Loading review queue..." />
      </PageShell>
    );
  }

  if (forbidden) {
    return (
      <PageShell mode="command">
        <Card variant="command">
          <EmptyState
            icon={<span className="text-2xl">🔒</span>}
            title="Not available"
            message="The review queue is for parents and helpers."
          />
        </Card>
      </PageShell>
    );
  }

  return (
    <PageShell mode="command">
      <PageHeader
        title="Review Queue"
        subtitle="Approve completed chores and manage takeover requests."
      />

      <div className="space-y-5">
        <div className="flex flex-col gap-3">
          <Tabs
            ariaLabel="Review kind"
            options={KIND_TABS}
            value={kindFilter}
            onChange={setKindFilter}
          />
          <SegmentedControl
            ariaLabel="Review status"
            options={STATUS_OPTIONS}
            value={statusFilter}
            onChange={setStatusFilter}
          />
        </div>

        {actionError && (
          <p role="alert" className="text-sm text-coral-ink font-bold">
            {actionError}
          </p>
        )}
        {loadError && (
          <p role="alert" className="text-sm text-coral-ink font-bold">
            {loadError}
          </p>
        )}

        {reviews.length === 0 ? (
          <Card variant="command">
            <EmptyState
              icon={<span className="text-2xl">✓</span>}
              title="Nothing here"
              message="No reviews match this filter."
            />
          </Card>
        ) : (
          <div className="space-y-3">
            {reviews.map((review) => {
              const canDecide =
                review.kind === "completion"
                  ? me?.canApprove === true && review.jobAssignedTo !== me?.userId
                  : me?.canAuthor === true;
              const canWithdraw = isRequester(review.requestedBy, me?.userId);
              const pending = review.status === "pending";
              const takeoverPair =
                review.kind === "takeover" && (review.fromAssigneeName || review.toAssigneeName)
                  ? `${review.fromAssigneeName || "Current owner"} → ${review.toAssigneeName || review.requestedByName || "Requester"}`
                  : null;

              return (
                <Card key={review.id} variant="command" accent="sunny" className="p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-display text-lg font-bold text-ink">
                          {review.jobName || "Unknown Job"}
                        </h2>
                        {me?.showPoints && shouldShowPointsBadge(review.jobPoints ?? 0) && (
                          <Badge status="points">{review.jobPoints} pts</Badge>
                        )}
                      </div>
                      <p className="text-sm text-ink-muted">
                        Asked by {review.requestedByName || "Someone"} • {displayDate(review.createdAt)}
                      </p>
                      {takeoverPair && (
                        <p className="text-sm font-bold text-ink mt-1">{takeoverPair}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Badge status="neutral">
                        {review.kind === "takeover" ? "Takeover" : "Completion"}
                      </Badge>
                      <Badge status={statusTone(review.status)}>{review.status}</Badge>
                    </div>
                  </div>

                  {review.kind === "takeover" && review.expiresAt && (
                    <p className="text-xs text-ink-muted">
                      {takeoverDeadlineLabel(review.status)} {displayDate(review.expiresAt)}
                    </p>
                  )}

                  {review.decidedAt && (
                    <p className="text-xs text-ink-muted">
                      Decided by {review.reviewerName || "the system"} • {displayDate(review.decidedAt)}
                    </p>
                  )}

                  {review.notes && (
                    <p className="text-sm text-ink italic bg-alabaster px-3 py-2 rounded-lg border border-ink/10">
                      &quot;{review.notes}&quot;
                    </p>
                  )}

                  {pending && rejectingId === review.id ? (
                    <div className="space-y-2 pt-2 border-t border-ink/10">
                      <Textarea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder={
                          review.kind === "takeover"
                            ? "Why decline this request? (optional, recorded in history)"
                            : "Why is this going back? (optional, recorded in history)"
                        }
                        rows={3}
                      />
                      <div className="flex gap-2">
                        <Button
                          variant="warning"
                          size="sm"
                          disabled={busyId === review.id}
                          onClick={() => decide(review.id, "rejected", notes)}
                        >
                          {rejectActionLabel(review.kind)}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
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
                    <div className="flex flex-wrap gap-2 pt-2 border-t border-ink/10">
                      {pending && canDecide && (
                        <>
                          <Button
                            variant="success"
                            size="sm"
                            disabled={busyId === review.id}
                            onClick={() => decide(review.id, "approved")}
                          >
                            Approve
                          </Button>
                          <Button
                            variant="warning"
                            size="sm"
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
                          size="sm"
                          disabled={busyId === review.id}
                          onClick={() => withdraw(review.id)}
                        >
                          Withdraw
                        </Button>
                      )}
                      <Button variant="ghost" size="sm" href={`/jobs/${review.jobId}`}>
                        View Job
                      </Button>
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </PageShell>
  );
}
