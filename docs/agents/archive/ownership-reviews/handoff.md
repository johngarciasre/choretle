# Ownership, takeovers and the review queue — session handoff

**Plan (archived):** `/home/fezzik/.opencode/plan/archive/ownership-reviews.md`. Read §0, §3 (O1–O11), §13, §14
and §16 first. Decisions O1–O11 are settled; do not re-open one in a diff — stop and ask.

**As of 2 Dec 2026 (UTC):**

| | |
|---|---|
| Branch | `feat/reviews-queue`, based on `main` `2d965df` |
| Commits | `1aeda83` baseline fix → `97aecbf` test-week anchor → `601dc9b` **P0** → `3955c3f` **P1** → `760b856` UTC day-key → `6864563` **P2** → `208cb09` **P3** → `f8ebdc3` **P4** → `57d42e2` **P5** → merged at `b76c75e` |
| State | **P0–P5 complete and reviewed. The plan is complete and merged to `main`.** |
| Pushed / merged | Merged to `main` at `b76c75e` and pushed to `origin/main`; `production` untouched. |
| Gate on this branch | 48 files / **602 tests**, `America/Los_Angeles` **and** `Asia/Tokyo`; build clean with the 3 known warnings |

`fix/main-red-baseline` points at `97aecbf`; the `feat/reviews-queue` merge into `main` contains it,
so no separate merge is needed.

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

**Still open after P5 / pre-merge:**

- **005 on a long-lived database (pre-merge deployment check).** The partial unique index fails if
  the legacy `POST /api/reviews` already stacked two pending rows of one kind on a job. Pre-flight
  `select job_id, kind, count(*) … having count(*) > 1` before applying; decide which row wins.
  Fresh PGlite/CI is fine.
- **No takeover-ask UI** (see "What remains after P5"): the endpoint is real, the button is not.
- P4 preferences, recorded not diffed: the pending-takeover predicate is pasted three times
  (`retirement.ts:95-98`, `:148-154`, `:172-178`) and could be one constant; there is no comment
  next to the load-bearing `under_review OR` recording the 2 Dec decision; `decided_at` uses
  `applyReview`'s wall clock, not the tick's `now`; the tick and retirement fixtures create takeover
  rows the request route cannot produce (NULL requester/assignee triple, `requested_by =
  from_assignee`).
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
5. §8's "expiry unfreezes retirement" premise was open at the time; **resolved 2 Dec 2026 by
   item 6** — retirement now consults pending takeovers, so expiry-before-retirement is real.

### Resolved 2 Dec 2026 (human)

6. **§8's premise was fixed in retirement, not dropped (implemented in P4).** `markLostJobs` now
   carries a `kind='takeover' AND status='pending'` guard so a live request really does freeze a
   `lost` retirement; expiry-then-retirement in the same tick unfreezes its job. The guard does
   **not** block the `under_review → auto-approve` path (O6/D11): a pending takeover on submitted
   work is resolved by O7 when `completeJob` runs. §12's same-tick test stands.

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

## P4 — what exists

| File | What it does |
|---|---|
| `src/lib/review.ts` | `expireTakeovers(householdId, now)` (`:329-375`): household-scoped pending takeovers with `expires_at <= now`, each decided through `applyReview('expired', {actorId:null, source:'system'})`; returns the count actually expired. No second writer, no second history format. A NULL deadline is never treated as past due, and a second sweep is a no-op because the row is no longer pending. |
| `src/lib/tick.ts` | Expiry is phase 3, between catch-up and retirement, in its own `try`/`catch` (`:170-182`). `takeoversExpired` rides `HouseholdDay`, `UnitResult` and `TickResult`, aggregated in `runTick` whether the unit succeeded or failed. `runHouseholdDay` returns it; the persisted `scheduler_runs` row does **not** carry it (no migration scheduled). |
| `src/lib/retirement.ts` | The scheduled and one-off candidate queries skip `todo`/`doing` jobs with a pending takeover, written as `(j.status='under_review' OR NOT EXISTS (...))` (`:144-181`); `retireJob`'s UPDATE re-asserts the same guard (`:91-101`). The `under_review` carve-out keeps D11 auto-approval, where O7 cancels the request. |
| Tests | `review.test.ts` (past/future/NULL deadline, second run, household scoping, completion rows), `retirement.test.ts` (scheduled + one-off freeze, scheduled + one-off auto-approval, direct `retireJob` re-assert), `tick.test.ts` (same-tick discriminator + persisted `jobs_lost`, second run, future deadline, expiry-failure isolation), `reconcile.test.ts` (the `losses` path is frozen and the freeze ends), `takeover-reviews.test.ts` (new request after expiry, late approval 409). |

P4 semantics P5 depends on:

- A live pending takeover freezes `lost` retirement. `under_review` work still auto-approves; O7 resolves the request. An `under_review` job with a past-deadline request is expired first, then auto-approved.
- An expired-but-unswept request still blocks a **new** request until the next tick: the unique index sees it as pending and the request route refuses a duplicate. Inherent to the tick's cadence, not a UI bug.
- The reconcile `REMOVED_FROM_SLATE` path (`src/lib/reconcile.ts:442-447`) calls `retireJob`, so the freeze applies there too. After the request is decided, the job lingers until the next reconcile edit (or the slate's next generation) retires or deletes it; accepted as the consequence of the human's freeze, not a P4 defect.
- `takeoversExpired` is visibility on the run result (`TickResult`/`UnitResult`/`HouseholdDay`), not a persisted column. The §12 claim the persisted record must support — `jobs_lost` in the same tick — is asserted.
- `decided_at` on a swept row is `applyReview`'s wall clock, not the tick's `now`; the deadline comparison uses the tick's `now`. Consistent with every other decision path; accepted.

## P5 — what exists

| File | What it does |
|---|---|
| `src/app/api/reviews/route.ts` | `GET` is gated to `canApprove` (adult parent/helper); kid/tablet PINs get 403. Optional `status` (all five values) and `kind` (both) filters, validated; flat camelCase rows with `requestedByName`, `reviewerName`, `jobAssignedTo`, `expiresAt`, `decidedAt`. The old nested/snake-case mismatch is gone. |
| `src/app/reviews/page.tsx` | Kind tabs (All/Completions/Takeovers), five status filters, requester and decider, deadline/expiry, legacy notes, Approve/Reject with a per-row note, Withdraw for the requester, View Job; a 403 message for non-approvers. The reject note is sent as `notes` and recorded in `job_history.details`. |
| `src/app/jobs/[jobId]/page.tsx` | Completion Approve/Send Back for `canApprove`, hidden for the assignee and routed through `PUT /api/reviews/[reviewId]`; requester Withdraw for both kinds (the only surface a PIN requester can reach); Release only for `todo`/`doing`; clearer takeover 403 copy. |
| `src/app/api/auth/me/route.ts` | `canApprove` beside `canAuthor`; the pages gate on the predicate, not `role`. |
| `src/app/api/reports/route.ts`, `src/app/reports/page.tsx` | `completionRate` only for `canAuthor` on both the `task` and `task_completion` tabs; the page never recomputes it from counts, so a helper sees neither the percentage nor the bar. |
| `src/components/BacklogSection.tsx` | Quiet `pendingTakeoverBy` marker. |
| `scripts/seed.mjs` | New review columns; pending completion, approved completion, pending takeover and expired takeover (timestamps ordered); idempotent delete/rebuild; smoke = 4 households / 8 jobs / 9 reviews. |
| Docs | `docs/pages/reviews.md` rewritten; README, KID_AUTH_SPEC, MARKET_POSITION, CHORE_GENERATION and INCOMPLETE_FEATURES corrected; `gaps.md`/`next.md` record the remaining seams. |

P5 semantics:

- The queue **read** gate is `canApprove`; helpers need to read completion rows they may decide. Takeover actions remain `canAuthor`, and the owner's Release stays on the job page. "The queue is for the leader" is a copy rule, not the read gate.
- A completion decision goes through `PUT /api/reviews/[reviewId]`; the job page's Approve no longer calls the jobs route. The assignee never sees Approve/Send Back, and the API refuses self-approval.
- Withdrawal is the requester's own lever for both kinds. The job page offers it to PIN requesters the adult-gated queue cannot serve.
- `completionRate` is **absent** (not null) for non-leaders; the reports page hides the bar when the key is absent.
- The queue's `notes` column is legacy; the reject reason lives in `job_history.details`, and the docs say so.

## What remains after P5 (recorded, not fixed)

- **No UI creates a takeover.** `POST /api/jobs/[jobId]/takeover` is implemented and tested, but no page has an "ask to take this" button; §10 never listed one. This is the first follow-up if takeovers are to be used from a screen.
- `reviews.approved_by` is NULL on `applyReview` approvals; the decider is `reviewer_id`. `decision_source` has no `helper` value, so a helper's approval is labelled `leader`. `reviewed_at` is stamped only for `verify_required` jobs. Docs record all three.
- `takeoversExpired` rides the tick result but is not rendered; `scheduler_runs` has no column for it.
- An `under_review` job with no pending completion row (legacy/race) shows the waiting message rather than a fallback Send Back; a fallback would bypass `applyReview` (O2). The direct API lever remains.
- The queue's note display is the legacy column; a reject note is in history, not repeated on the row.
- Four hand-typed job/review shapes remain; the pending-takeover predicate is pasted three times in retirement; `decided_at` uses the wall clock; the tick/retirement fixtures create rows the request route cannot produce. Preferences, recorded.
- The reconcile `REMOVED_FROM_SLATE` freeze is bounded but not self-cleaning: a job can linger until the next edit.
- `005` on a long-lived database: pre-flight duplicate pending rows before applying.
- **Plan complete:** all §16 items are met as written. The missing ask button is the one user-facing seam the plan's surface list left out.

---

## Known after P5 — unrelated technical gaps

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
- Stale takeover approval is briefly `approved` before flipping to `expired`; a crash between the
  two leaves an approved row that never moved work, and P4's scan only looks at `pending`.
  Not abusable (no move, no payout); recorded as a preference.
- `.reviews/` held the P3, P4 and P5 review notes as an untracked repo-root artifact and was not
  committed; it has since been moved to `/home/fezzik/.opencode/archive/ownership-reviews-reviews/`.

---

## Process for the next dispatcher

- One writer, then **one** fresh reviewer that also audits the tests; there is no separate
  `code-quality` pass per phase (it is sprint-end only now). The reviewer runs the full gate once,
  on the final tree, and only the affected tests on a re-review. The Dispatcher never edits
  `src/**`, `db/**` or `scripts/**`.
- Discovery goes through `explore`; briefs carry explicit `file:line` refs.
- Gate: `npm run test:run && TZ=Asia/Tokyo npm run test:run && npm run build` (3 known Turbopack
  warnings are expected). `production` is read-only. On this host the default-worker suite can hit
  PGlite `resetDb` hook timeouts; HEAD shows the same, so it is environmental — retry on a quiet
  machine, and use `--maxWorkers=4` only to diagnose (it is not the gate). A vitest worker cap is the
  durable fix if it recurs.
