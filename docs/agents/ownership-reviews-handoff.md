# Ownership, takeovers and the review queue — session handoff

**Plan:** `/home/fezzik/.opencode/plan/ownership-reviews.md`. Read §0, §3 (O1–O11), §13, §14
and §16 first. Decisions O1–O11 are settled; do not re-open one in a diff — stop and ask.

**As of 2 Dec 2026 (UTC):**

| | |
|---|---|
| Branch | `feat/reviews-queue`, based on `main` `2d965df` |
| Commits | `1aeda83` baseline fix → `97aecbf` test-week anchor → `601dc9b` **P0** → `3955c3f` **P1** → `760b856` UTC day-key → `6864563` **P2** → `208cb09` **P3** |
| State | **P0–P3 complete and reviewed.** P4 is next. P4–P5 not started. |
| Pushed / merged | No. Nothing pushed; `main` and `production` untouched. |
| Gate on this branch | 47 files / **570 tests**, `America/Los_Angeles` **and** `Asia/Tokyo`; build clean with the 3 known warnings |

`fix/main-red-baseline` points at `97aecbf`; `feat/reviews-queue` already contains it, so merging
`feat/reviews-queue` alone is enough.

---

## Why the baseline commits precede / sit beside the phases (do not re-open them)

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
- `760b856 test(suite)` — the UTC-slice `today()` helpers in `generation.test.ts`, `e2e.test.ts`
  and `reports.test.ts` now use `todayIn("America/New_York")`, and the affected fixtures pin slate
  `created_at` / list dates to the household day's UTC midnight. Test-only; no production change.
  This is the "separate timezone bug" the earlier handoff left alone, fixed when it turned the gate
  red at the 2 Dec UTC rollover.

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

P1 semantics (P2 changed the permission order, Send Back and takeover handling; see the P2 section):

- `reviewer_id` is the decider; `approved_by` is NULL on every `applyReview` approval. A helper's
  approval is recorded as `decision_source='leader'` because the schema has no helper value.
- `reviewed_at` is stamped only when `verify_required = 1` (P0's `completeJob`); the approval tests
  use a verify job.

---

## Decisions — resolved and still open

**Still open for P4 / P5:**

- **§8's premise.** `markLostJobs` never consults reviews or `UNTOUCHED`, so a pending takeover
  never pinned a job from tick retirement in the first place. "Expire before retirement" will not
  change what the same tick retires. P4 needs either retirement learning about pending reviews or
  the §8 claim/test dropped.
- **005 on a long-lived database.** The partial unique index fails if the legacy `POST /api/reviews`
  already stacked two pending rows of one kind on a job. Pre-flight
  `select job_id, kind, count(*) … having count(*) > 1` before applying; decide which row wins.
  Fresh PGlite/CI is fine.
- P5 UI: hide/relabel the job-page Approve for the assignee and route it through
  `PUT /api/reviews/[reviewId]`; the API half of the self-approval fix is P2's.
- P5 UI, from the P3 review: the Release button is offered on an `under_review`/`done` job where
  clicking it can only `expire` the row (§11 behaviour, wrong promise) — guard it on
  `todo`/`doing`, or let P4's expiry clear the request first. The ex-owner 403 says "Parent access
  required" and the page shows it verbatim.
- P5 board sweep: backlog rows carry `pendingTakeoverBy` but `BacklogSection.tsx` does not render
  it; the job page and `my-jobs` each hand-type the job/review shapes (four copies total), and the
  job GET sends `fromAssignee`/`toAssignee` the page never reads.
- Test gap: no true owner-vs-leader concurrency case. PGlite serialises, so the sequential
  release-after-reject 409 is the real guard; do not pretend a concurrent test proves more.

---

### Resolved 1 Dec 2026 (human)

1. **§9 wins over the literal `UNTOUCHED` history predicate.** History rows stay (O5/§16.10), but
   `UNTOUCHED` stops counting `takeover_rejected` / `takeover_withdrawn` / `takeover_expired`.
   `takeover_approved` still counts, because it moved work.
2. **Send Back records a rejection in P2.** `PUT /api/jobs/[jobId] {status:'doing'}` from
   `under_review` decides the pending completion row via `applyReview(..., 'rejected')`, so history
   is `review_rejected` and the row is no longer pending.
3. **A non-author assignee cannot direct-complete while their completion review is pending.** P2
   refuses `status:'done'` from the assignee unless `canAuthor(auth)`; §6's leader direct completion
   stays. The UI half remains P5.
4. **A leader may cancel a pending takeover** as well as a completion row. `cancelSource` stays
   kind-agnostic; O8 defines the requester's right, not an exclusive one.
5. §8's "expiry unfreezes retirement" premise is still open for P4 (`markLostJobs` does not consult
   reviews or `UNTOUCHED`).

## P2 — what exists

| File | What it does |
|---|---|
| `src/app/api/jobs/[jobId]/takeover/route.ts` | `POST` creates one pending takeover: household `403`; GET's restricted read gate (`404`); pool `409`; own job `400`; status not `todo`/`doing` `409`; pending duplicate `409` from the pre-check and the partial unique index; `expires_at = takeoverExpiresAt(now)`. Returns the raw row. |
| `src/lib/review.ts` | `TAKEOVER_TTL_MS` (24h), `takeoverExpiresAt()` for P4 to reuse, and `cancelPendingTakeoversForJob()` — the direct-reassignment counterpart to O7, routed through `applyReview`. |
| `src/app/api/reviews/[reviewId]/route.ts` | Kind decides the rules. `completion` keeps every P1 rule. `takeover` approve/reject is `canAuthor` only in P2 (`source='leader'`); no `canApprove` and no self-approval check, so P3's owner release is not pre-empted. `cancelled` stays requester-or-leader for both kinds. |
| `src/app/api/jobs/[jobId]/route.ts` | Direct reassignment writes `reassigned` history (names both owners) then cancels pending takeovers. Send Back (`under_review → doing`) decides the pending completion row as `rejected` through `applyReview`; a raced `applied:false` falls through to a status-CAS `409`. A non-author assignee direct-`done` with a pending completion row is `403` before any payout; a leader may still direct-complete. |
| `src/lib/reconcile.ts` | `UNTOUCHED` ignores the three non-moving takeover actions; `takeover_approved` and completion decisions still count as a touch. |
| Tests | `src/__tests__/integration/takeover-reviews.test.ts` (18 cases incl. the reviewer's race and unique-index regressions), updated Send Back case in `completion-reviews.test.ts`, 2 real-history `UNTOUCHED` cases in `reconcile.test.ts`, TTL unit test in `review.test.ts`. |

P2 semantics P3–P5 depend on:

- The review route's **kind-first** order splits permission by kind. P3's owner arm now sits there: on `approved`, a non-null current `job.assigned_to === auth.userId` → `owner` (checked before `canAuthor`); otherwise `canAuthor` → `leader`; otherwise `403`. `rejected` stays `canAuthor` only (owner reject is absent, §15).
- `applyReview`'s compare-and-set is unchanged: approval moves `assigned_to` only while the job is open, still owned by `from_assignee`, and `to_assignee` still a member. Stale → row `expired`, no move.
- Direct reassignment now cancels pending takeovers. A request approved after an out-of-band reassignment still resolves `expired` inside the CAS.
- Send Back no longer leaves a pending completion row. A later approval of the same row is `409` because the row is decided.
- A pending completion review blocks only a **non-author assignee's** direct `done`. The leader path still pays once through `completeJob`, and O7 resolves the row `approved`/`system`.
- Leader can cancel a takeover (`cancelSource` unchanged), recorded as `takeover_withdrawn` with source `leader`.

## P3 — what exists

| File | What it does |
|---|---|
| `src/app/api/reviews/[reviewId]/route.ts` | Takeover arm (`:111-132`): on `approved`, non-null current `job.assigned_to === auth.userId` → `decision_source='owner'`, checked **before** `canAuthor`; otherwise `canAuthor` → `leader`; otherwise `403`. `rejected` stays `canAuthor` only; owner reject is deliberately absent (§15). `cancelled`, `completion` and unknown-kind arms unchanged. |
| `src/app/api/jobs/[jobId]/route.ts` | GET returns `pendingReviews` (camelCase: `id`, `kind`, `requestedBy`, `requestedByName`, `fromAssignee`, `toAssignee`, `expiresAt`, `status`), read after the restricted read gate. `loadPendingReviews` is shared, and `jobPayload` adds it to every successful PUT return, read **after** the write — including the completion row a Submit just created (reviewer fix). |
| `src/app/jobs/[jobId]/page.tsx` | `getSession` keeps `userId`; the status card shows "<name> would like to take this" to any reader, and **Release** only when `job.assignedTo === userId`. `handleRelease` PUTs `{status:'approved'}` and refetches on success or 409. The completion Approve/Send Back block and `isReviewer` are untouched (P5). |
| `src/app/api/jobs/kanban/route.ts` | One correlated scalar subquery → `pendingTakeoverBy` (requester name, `null` when none) on today's and backlog rows; `LIMIT 1` is exact against the partial unique index. |
| `src/components/KanbanBoard.tsx`, `src/app/my-jobs/page.tsx` | `KanbanJob.pendingTakeoverBy`; quiet `text-xs text-ink/40` line "<name> asked to take this"; no button, no colour. |
| `src/lib/reviewCopy.ts` (+ `.test.ts`) | Pure copy module (`Release`, prompt, marker) because there is no component-test harness; the unit test pins "Release" and the absence of "approve". |
| Tests | `src/__tests__/integration/takeover-reviews.test.ts` is now 29 cases: owner release, PIN-session owner, leader-owner → `owner`, leader-owner reject → `leader`, ex-owner 403, release-after-reject 409, owner-cannot-reject 403, job GET `pendingReviews`, kanban `pendingTakeoverBy`, and the PUT-payload regression. |

P3 semantics P4–P5 depend on:

- Owner release checks the **current** `assigned_to`, not `from_assignee`. An out-of-band move leaves the actor at a 403; if the job moved but the actor still owns it, `applyReview`'s CAS expires the row and moves nothing (§11).
- A leader-owner approving records `owner`; the same person rejecting records `leader`. A consumer must not infer "this was a leader decision" from the person's role.
- `GET /api/jobs/[jobId]` and every successful `PUT` now carry `pendingReviews`. The job page replaces its whole `job` with the PUT payload, so the two must stay in step (this is what the P3 review fixed).
- A pending takeover can outlive a `doing → under_review` submit. Release on an `under_review` job is a 200 with the row `expired` and no move; P4's expiry is the cleaner answer.

## P4 brief (next phase)

Read §8, §11, §12's expiry cases, §13's P4 mandate and §14's P4 row.

- `expireTakeovers(householdId, now)` in `src/lib/review.ts`, called from `runHouseholdDay()` in
  `src/lib/tick.ts` **before** retirement. Each row with `status='pending'`, `kind='takeover'`,
  `expires_at <= now`: `status='expired'`, `decision_source='system'`, `reviewer_id=NULL`, a
  `takeover_expired` history row. Reuse `takeoverExpiresAt`'s clock discipline; no `::date`.
- Run-record visibility: §12 asks that the *same* tick's run record count what expiry unfroze, not
  just the next day's.
- **Open before writing:** §8's premise is false as the code stands — `markLostJobs` never consults
  reviews or `UNTOUCHED`, so expiring a request does not change what the same tick retires. P4 needs
  the human to choose: teach retirement about pending reviews, or drop §8's same-tick claim and its
  test. Do not silently implement either.
- **Do not start P5 in the same run** unless the human says so.

---

## Known, not P3's business

- `jobPayload` in `src/app/api/jobs/[jobId]/route.ts` now runs one reviews read after every
  successful PUT. If that read throws, a status change that already committed answers 500; the
  write is not rolled back. Low risk on the same connection, accepted because the alternative was
  an untestable client merge. A later cleanup can read before the write or tolerate the failure.

- **Direct reassignment is not atomic with the status CAS** (`src/app/api/jobs/[jobId]/route.ts`):
  the `assigned_to` UPDATE and the later `WHERE id = ? AND status = ?` write are separate
  statements. A completion winning between them can leave a `done` job's owner changed while the
  caller gets 409. Needs one transaction; the repo has no nested transactions. Reviewer preference.
- The takeover route's cross-household branch answers 403 in code but RLS shadows it to 404, same as
  `GET`. Consistent and leaks less; P5 contract question.
- Send Back by an adult non-approver can record a completion `rejected` with `source: leader`; the
  state effect was already allowed before P2. Audit-label/authority parity is a P5 question, not a
  new privilege.
- The takeover POST returns a raw snake_case review row (consistent with `/api/reviews`); the jobs
  API is camelCase. P5 consumer decision.
- The restricted-session read gate is duplicated inline between `GET /api/jobs/[jobId]` and
  `POST .../takeover`; drift risk.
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
- `.reviews/` is an untracked review artifact at the repo root (now holding the P3 review); not
  committed.

---

## Process for the next dispatcher

- One writer, then **one** fresh reviewer that also audits the tests; there is no separate
  `code-quality` pass per phase (it is sprint-end only now). The reviewer runs the full gate once,
  on the final tree, and only the affected tests on a re-review. The Dispatcher never edits
  `src/**`, `db/**` or `scripts/**`.
- Discovery goes through `explore`; briefs carry explicit `file:line` refs.
- Gate: `npm run test:run && TZ=Asia/Tokyo npm run test:run && npm run build` (3 known Turbopack
  warnings are expected). `production` is read-only.
