# Ownership, takeovers and the review queue — session handoff

**Plan:** `/home/fezzik/.opencode/plan/ownership-reviews.md`. Read §0, §3 (O1–O11), §13, §14
and §16 first. Decisions O1–O11 are settled; do not re-open one in a diff — stop and ask.

**As of 1 Dec 2026:**

| | |
|---|---|
| Branch | `feat/reviews-queue`, based on `main` `2d965df` |
| Commits | `1aeda83` baseline fix → `97aecbf` test-week anchor → `601dc9b` **P0** → `3955c3f` **P1** |
| State | **P0 and P1 complete and reviewed.** P2 is next. P2–P5 not started. |
| Pushed / merged | No. Nothing pushed; `main` and `production` untouched. |
| Gate on this branch | 45 files / **534 tests**, `America/Los_Angeles` **and** `Asia/Tokyo`; build clean with the 3 known warnings |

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

## P1 — what exists

| File | What it does |
|---|---|
| `src/app/api/jobs/[jobId]/route.ts` | On a successful `doing -> under_review`, inserts one `reviews` row: `kind='completion'`, `requested_by=actor`, `status='pending'`, `household_id` from the list, no `expires_at`. `ON CONFLICT DO NOTHING` guards the partial unique index; `verify_required` is not consulted. |
| `src/app/api/reviews/[reviewId]/route.ts` | `PUT` accepts `approved \| rejected \| cancelled`. Approve/reject require `canApprove` **and** `auth.userId !== jobs.assigned_to` (403, leader included) and `kind='completion'`; cancel requires `requested_by=actor` or `canAuthor`. Every decision goes through `applyReview`; `applied:false` → 409. A stale approval after a direct Send Back (`jobs.status` `todo`/`doing`) is 409. `DELETE` is a `cancelled` transition with the same O8 guard, 409 on replay. |
| `src/app/api/reviews/route.ts` | `POST` removed; `GET` kept for the queue page. |
| `src/lib/review.ts` | `writeHistory` skips the row when the job no longer exists (reviews carry no FK, and `DELETE /api/jobs` can orphan one). The decision still resolves the review row. |
| Tests | `src/__tests__/integration/completion-reviews.test.ts` (20 cases) plus rewritten review cases in `tenancy.test.ts`. Both reviewer fixes have regressions that fail without them. |

Semantics P2–P5 depend on:

- **Permission order:** the self-approval check runs before the `kind` check. P3's owner release must check `kind` first, or an owner is 403'd from releasing a takeover of *their own* job.
- P1 refuses `approved`/`rejected` on `kind='takeover'` rows (400). P2 adds the `canAuthor` decision; P3 adds the owner release.
- `cancelSource` lets a leader cancel **any** kind. §7 names only the requester for takeover withdrawal; P2 must decide whether the leader clear-stuck-row rule extends to takeovers.
- **Direct Send Back** (`PUT /api/jobs {status:'doing'}` from `under_review`) leaves the completion row pending. P1 now refuses a later approval with 409, so nothing is paid, but the row stays pending and `UNTOUCHED` freezes the job until it is cancelled.
- `reviewer_id` is the decider; `approved_by` is NULL on every `applyReview` approval. A helper's approval is recorded as `decision_source='leader'` because the schema has no helper value.
- `reviewed_at` is stamped only when `verify_required = 1` (P0's `completeJob`); the approval tests use a verify job.

---

## Decisions needed before P2 / P5 (the plan is silent or contradicts itself)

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
4. **Direct-completion self-approval bypass (P1 review; human-adjudicated 1 Dec 2026).**
   `PUT /api/jobs/[jobId] {status:'done'}` accepts the assignee's own completion (helper or leader),
   and O7 then system-approves their pending completion review and pays them. The review endpoint's
   403 is bypassed. §6 explicitly allows a leader to "complete the job directly"; §13's P1 mandate
   and §16.4 say self-approval must be unreachable by every route. **Ruling: accept §6, do not change
   the job route in P1; record it.** P2/P5 must decide: hide/relabel the job-page Approve for the
   assignee (§10), route the page's Approve through `PUT /api/reviews/[reviewId]`, and/or refuse
   direct `done` by the assignee while a pending completion review exists. The **helper** half is the
   §2 "helper can approve their own work" defect, so it should not be dropped silently.
5. **Direct Send Back leaves the proposal pending.** `PUT /api/jobs {status:'doing'}` from
   `under_review` (the job page's Send Back) does not decide the completion row. P1's route now
   refuses a later approval with 409, so nothing is paid, but the row stays pending and `UNTOUCHED`
   freezes the job. Decide in P2/P5 whether Send Back means `rejected` (history `review_rejected`) or
   `cancelled`, or route the page through the review endpoint.

---

## P2 brief (next phase)

Read §3 (O3–O5, O7–O9), §7, §11, §12's takeover integration list and the §14 P2 row. Read
decisions 1–5 above before writing.

- `POST /api/jobs/[jobId]/takeover`: auth; job/list in the caller's household (403); the restricted
  read gate exactly as `GET`; named owner only (pool 409); not the caller's own job (400); `todo` or
  `doing` only (409); no pending takeover (the partial unique index is the real guard);
  `expires_at = now + takeoverTtl` from `src/lib/review.ts`.
- `PUT /api/reviews/[reviewId]` takeover decisions: `rejected` is `canAuthor` only; `approved` is
  `canAuthor` in P2. Route through `applyReview`, map `applied:false` to 409. The compare-and-set is
  inside the moving UPDATE (`status IN ('todo','doing')`, `assigned_to = from_assignee`,
  `to_assignee` still a member); stale → row `expired`, no move. Restructure the route's
  self-approval/kind order so the P3 owner release is not 403'd (see P1 semantics above).
- Direct reassignment in `PUT /api/jobs/[jobId]` cancels pending takeovers (O7's counterpart) and
  writes the missing `reassigned` history row.
- Withdrawal already flows through `cancelSource`; verify it on a takeover row and decide whether a
  leader's clear-stuck-row rule applies (§7 names only the requester).
- Tests from §12: request + leader approve moves with source; leader reject changes nothing and
  allows a new request; requester withdraw then re-request; pool refused; `under_review` refused;
  helper cannot approve another's takeover; O7 completion cancels the row and a later approval is
  409; restricted session cannot read/request (404) but can request on a readable job; direct
  reassignment + pending approval is a stale `expired`, no move.
- **Do not start P3 in the same run** unless the human says so.

---

## Known, not P1's business

- **`DELETE /api/jobs` has no authorisation beyond household membership** (`src/app/api/jobs/route.ts:210-239`):
  a kid PIN session can delete any job in the household. Reproduced by the P1 reviewer. This is the
  source of orphaned reviews (P1's `writeHistory` guard handles the decision path). Fix before the
  review queue is used in anger; `canAuthor` or the same assignment rule as `PUT`.
- `src/lib/db/service.ts:377-408` `updateJobStatus` can write `done`/`completed_at` with no payout or
  history. No callers today; a loaded gun for O2. Delete it or route it through `completeJob`.
- `approved_by` is NULL on every `applyReview` approval, so §4's "always equals `reviewer_id`" no
  longer holds. Nothing reads it; P5 doc fix.
- A helper's approval is recorded as `decision_source='leader'`; the schema has no helper value.
  P5 vocabulary/doc pass.
- `reviewed_at` is stamped only for `verify_required` jobs; §12's wording says it is set on approval.
  Decide whether a review approval should stamp it regardless, or the §12 wording is verify-only.
- The queue page's "Mark for Rework" still sends `{status:"doing"}` → 400, and its GET shape does not
  match `ReviewItem`; P5 UI sweep.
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
