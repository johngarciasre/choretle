# Ownership, takeovers and the review queue — session handoff

**Plan:** `/home/fezzik/.opencode/plan/ownership-reviews.md`. Read §0, §3 (O1–O11), §13, §14
and §16 first. Decisions O1–O11 are settled; do not re-open one in a diff — stop and ask.

**As of 1 Dec 2026:**

| | |
|---|---|
| Branch | `feat/reviews-queue`, based on `main` `2d965df` |
| Commits | `1aeda83` baseline fix → `97aecbf` test-week anchor → `601dc9b` **P0** |
| State | **P0 complete and reviewed.** P1 is next. P2–P5 not started. |
| Pushed / merged | No. Nothing pushed; `main` and `production` untouched. |
| Gate on this branch | 44 files / **514 tests**, `America/Los_Angeles` **and** `Asia/Tokyo`; build clean with the 3 known warnings |

`fix/main-red-baseline` points at `97aecbf`; `feat/reviews-queue` already contains it, so merging
`feat/reviews-queue` alone is enough.

---

## Why two commits precede P0 (do not re-open them)

`main` was **red** at launch on 1 Dec 2026 (3 failures), and another 19 tests were date bombs that
went red at the UTC rollover. The human authorized fixing both before P0.

- `1aeda83 fix(slates)` — restores `viaTag` by reading the slates' durable `slate_tags`
  configuration instead of `isExplicit` (which `resolveSlateTaskSet` erases when it materialises a
  `slate_tasks` row for a tag-matched task), and rebuilds two fixtures that generated on a hardcoded
  past day. **Known widening:** a task both explicit and tag-covered now names the tag; truthful,
  slightly broader than the old flag rule. A narrower fix needs recorded provenance on `slate_tasks`.
- `97aecbf test(suite)` — anchors the remaining week fixtures on `nextTuesday()` from
  `todayIn("America/New_York") + 2`, derives every weekday with `addDaysToLocalDate`, and pins
  slate `created_at` to the anchor in the retirement/recurrence helpers. `markLostJobs`/due-date
  arithmetic stays explicit because it never reads the clock.

The UTC-slice `today()` helpers in `generation.test.ts:14`, `e2e.test.ts:7` and `reports.test.ts:9`
are a **separate** timezone bug and were deliberately left alone.

---

## P0 — what exists

| File | What it does |
|---|---|
| `db/migrations/005_reviews.sql` | `kind`, `requested_by`, `from_assignee`, `to_assignee`, `decision_source`, `decided_at`, `expires_at`; kind/status/source checks; partial unique `(job_id, kind) where status='pending'`; household-pending and expiry indexes. Safe to execute twice. |
| `src/lib/review.ts` | `applyReview()` — the only writer of a decision. |
| `src/lib/jobCompletion.ts` | O7 cleanup before the payout. |
| `src/lib/reconcile.ts` | `UNTOUCHED` counts only **pending** reviews. |
| Tests | `src/lib/review.test.ts` (17), `src/__tests__/reviews-schema.test.ts` (8), 2 mirror tests at the end of `src/__tests__/reconcile.test.ts`. |

Semantics that later phases depend on:

- **Order:** decide the review row with `UPDATE … WHERE status='pending' RETURNING *` first; only
  then apply the effect. Zero rows → `applied: false`; callers map it to **409**.
  A stale takeover approval returns `applied: true` with `changedJobId: null` and the row flipped to
  `expired`.
- **Completion:** `approved` → `completeJob(jobId, { actorId, reason })`, never a second payout.
  `rejected`/`cancelled` → job `under_review → doing`, history `review_rejected` /
  `review_withdrawn`, nothing paid, `reviewed_at` untouched. `expired` is **refused** (O6).
- **Takeover:** `approved` is one UPDATE requiring `status IN ('todo','doing')`,
  `assigned_to = from_assignee` (**`=`, not `IS NOT DISTINCT FROM`** — a NULL must not match a pool
  job) and `to_assignee` still a member of the review's household. Stale → row `expired`,
  `decision_source='system'`, history `takeover_expired`, no move. `rejected`/`cancelled`/`expired`
  → history only, no move.
- **History format:** `review <kind> <decision> (source: <source>)[: <reason>]`; actor in
  `user_id`. Completion approval delegates its single history row to `completeJob`, passing that
  string as `reason`.
- **O7:** `completeJob` resolves pending items *before* the payout, through `applyReview`:
  takeovers → `cancelled` (reason "job completed"), a pending completion → `approved` with
  `decision_source='system'`. The row is decided before the nested `completeJob`, which early-returns
  on `done` — no recursion, one payout. A cleanup failure is caught and logged: a done-but-unpaid
  job is unrecoverable, a surviving pending row is not.
- `changedJobId` = the job id only when `jobs.status`/`assigned_to` actually changed.

---

## Decisions needed before P2 / P4 (the plan is silent or contradicts itself)

1. **§9 vs §5.** Every decision writes a `job_history` row, and `job_history` is already an
   `UNTOUCHED` predicate. So a rejected/expired takeover does **not** unfreeze a job for reconcile;
   the P0 mirror tests insert a history-free review row to observe the narrowing. §12's
   "an edit after a rejected takeover reassigns the still-`todo` job" cannot pass with a real
   decision. Pick one before P2:
   - accept that a decided takeover leaves the job touched and drop that §12 case;
   - exclude review-decision history actions from `UNTOUCHED` (a design change);
   - stop writing history for takeover decisions (violates §5/§16.10).
2. **§8's premise.** `markLostJobs` never consults reviews or `UNTOUCHED`, so a pending takeover
   never pinned a job from tick retirement in the first place. "Expire before retirement" will not
   change what the same tick retires. P4 needs either retirement learning about pending reviews or
   the §8 claim/test dropped.
3. **005 on a long-lived database.** The partial unique index fails if the legacy `POST /api/reviews`
   already stacked two pending rows of one kind on a job. Pre-flight
   `select job_id, kind, count(*) … having count(*) > 1` before applying; decide which row wins.
   Fresh PGlite/CI is fine.

---

## P1 brief (next phase)

Read §6, §12 (integration list) and the §14 P1 row.

- On `doing → under_review` in `PUT /api/jobs/[jobId]` (`src/app/api/jobs/[jobId]/route.ts:197-208`),
  insert exactly one row: `kind='completion'`, `requested_by=actor`, `status='pending'`,
  `household_id` from the list. No `expires_at`; `verify_required` is not consulted.
- `PUT /api/reviews/[reviewId]`: `approved`/`rejected` requires `canApprove(auth)` **and**
  `auth.userId !== job.assigned_to` (self-approval is 403 even for a leader); `cancelled` requires
  `requested_by = auth.userId` or `canAuthor`. Route every decision through `applyReview`, map
  `applied:false` to 409.
- `DELETE /api/reviews/[reviewId]` becomes `cancelled`, not a delete.
- Delete `POST /api/reviews` entirely (it accepts a client-supplied `reviewerId`).
- Tests: one pending row on submit, approve pays once, reject returns to `doing`, self-approval 403,
  withdraw → `doing` + `cancelled` + a second withdraw 409, `POST` gone (404/405).
- **Do not start P2 in the same run** unless the human says so.

---

## Known, not P0's business

- `src/lib/db/service.ts:377-408` `updateJobStatus` can write `done`/`completed_at` with no payout or
  history. No callers today; a loaded gun for O2. Delete it or route it through `completeJob`.
- `approved_by` is NULL on every `applyReview` approval, so §4's "always equals `reviewer_id`" no
  longer holds. Nothing reads it; P5 doc fix.
- `POST /api/reviews` will now **500** on a duplicate pending row because of the new index. P1
  removes it; expected until then.
- Stale takeover approval is briefly `approved` before flipping to `expired`; a crash between the
  two leaves an approved row that never moved work, and P4's scan only looks at `pending`.
  Not abusable (no move, no payout); recorded as a preference.
- `.reviews/` is an untracked review artifact at the repo root; not committed.

---

## Process for the next dispatcher

- One writer, then a **fresh** reviewer, then a fresh code-quality pass; the reviewer runs the gate
  itself. The Dispatcher never edits `src/**`, `db/**` or `scripts/**`.
- Discovery goes through `explore`; briefs carry explicit `file:line` refs.
- Gate: `npm run test:run && TZ=Asia/Tokyo npm run test:run && npm run build` (3 known Turbopack
  warnings are expected). `production` is read-only.
