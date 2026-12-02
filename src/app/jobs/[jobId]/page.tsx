"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { PageShell, Card, Badge, EmptyState, PageLoader } from "@/components/ui";
import { Button } from "@/components/ui";
import PhotoCarousel from "@/components/PhotoCarousel";
import PhotoUploadModal from "@/components/PhotoUploadModal";
import { error } from "@/lib/logger";
import { statusStyle } from "@/lib/statusColor";
import { OWNER_RELEASE_LABEL, takeoverRequestPrompt } from "@/lib/reviewCopy";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";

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

let cachedSession: { householdId: string; role: string; userId: string } | null = null;

async function getSession(): Promise<{ householdId: string; role: string; userId: string }> {
  if (cachedSession) return cachedSession;
  const authRes = await fetch("/api/auth/me", { credentials: "include" });
  if (!authRes.ok) throw new Error("Not authenticated");
  const authData = await authRes.json();
  const householdId = authData.householdId;
  if (!householdId) throw new Error("No household ID");
  cachedSession = {
    householdId,
    role: authData.user?.role || "child",
    userId: authData.user?.id || "",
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
  const [role, setRole] = useState("child");
  const [userId, setUserId] = useState("");
  const [loading, setLoading] = useState(true);
  const [commentText, setCommentText] = useState("");
  const [showUpload, setShowUpload] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);

  useEffect(() => {
    if (!jobId) return;
    if (typeof window !== "undefined") document.title = "Choretle - Job Details";
    getSession().then((s) => { setRole(s.role); setUserId(s.userId); }).catch(() => {});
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

  const isReviewer = role === "parent" || role === "admin";

  if (!authChecked) return <PageShell><PageLoader label="Checking authentication..." /></PageShell>;
  if (loading) return <PageLoader label="Loading job..." />;
  if (!job) return <EmptyState icon={<span className="text-2xl">📝</span>} title="Job not found" message="The job you're looking for doesn't exist." />;

  // A takeover waiting on a decision. The sentence is for anyone who can read
  // the job; the button is the current assignee's alone. Leaders decide from the
  // queue (P5), so this block has no Approve/Reject.
  const pendingTakeover = (job.pendingReviews || []).find((r) => r.kind === "takeover");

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
          
          <div className="flex items-center gap-4">
            <Badge status="points">{job.points} pts</Badge>
            {job.verifyRequired && (
              <Badge status={job.reviewedAt ? "success" : "warning"}>
                {job.reviewedAt ? "Reviewed" : "Requires Review"}
              </Badge>
            )}
          </div>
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
                {job.verifyRequired && !isReviewer ? (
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
              isReviewer ? (
                <>
                  <Button variant="success" onClick={() => handleStatusChange("done")}>
                    Approve
                  </Button>
                  <Button variant="grape" onClick={() => handleStatusChange("doing")}>
                    Send Back
                  </Button>
                </>
              ) : (
                <p className="text-sm text-ink/60 font-medium">
                  Waiting for a parent to review this chore.
                </p>
              )
            )}
            {job.status === "done" && (
              <>
                <Button variant="success" disabled>Completed</Button>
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
              {userId && job.assignedTo === userId && (
                <Button
                  variant="grape"
                  disabled={releasing}
                  onClick={() => handleRelease(pendingTakeover.id)}
                >
                  {OWNER_RELEASE_LABEL}
                </Button>
              )}
            </div>
          )}

          {/* Outside the block above: a 409 refetches and the request is gone,
              so the message has to survive it. */}
          {releaseError && (
            <p className="text-sm text-coral font-medium">{releaseError}</p>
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
