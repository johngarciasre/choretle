# Unverified, deferred, and known-broken

Read this **before planning the next phase**. Nothing here is a regression in shipped behaviour — it
is either unproven, or a decision someone made and wrote down.

## Unverified — prove or fix these

- **The tick's claim protocol has no real concurrency test.** PGlite is a single serialised
  connection, so the "two ticks take different units" case in `src/__tests__/tick.test.ts` would
  **pass even with `FOR UPDATE SKIP LOCKED` deleted**. Mutual exclusion rests on the SQL being the
  documented Postgres idiom, not on evidence. Honest fixes: a second `pg` connection behind a flag,
  or a test asserting the emitted SQL contains the locking clause.
- **The seed script's `pg` branch was never executed** — only its PGlite path
  (`PGLITE_PATH=... node scripts/seed.mjs`). No Postgres server was available when it was written.
- **`next build` emits three Turbopack warnings.** `src/instrumentation.ts` is compiled into both the
  node and edge graphs, and the edge graph can statically reach `@/db` → `node:fs`. `register()`
  returns before evaluating the import, so it is noise. Attempts to hide the specifier risk the tick
  silently never loading — leave it.
- **`updateJobStatus()` can mark a job `done` without paying it.** `src/lib/db/service.ts:377-408`
  writes `done`/`completed_at` with no payout or history. No callers today, but it bypasses
  `completeJob()` and is a loaded gun for O2. Delete it or route it through `completeJob`.
- **Migration 005's partial unique index can fail on a long-lived database.** The legacy
  `POST /api/reviews` allowed stacked pending rows for one job; `create unique index` aborts the
  migration transaction on such a database. Pre-flight duplicates before applying to any dev/demo DB.
  Fresh PGlite/CI is fine.
- **The ownership-reviews plan's §8 premise is still wrong** — `markLostJobs` never reads reviews or
  `UNTOUCHED`, so a pending takeover never pinned a job from tick retirement. P4 must either teach
  retirement about pending reviews or drop the "same tick retires it" claim/test. The §9-vs-§5
  contradiction was resolved on 1 Dec 2026: `UNTOUCHED` ignores the three non-moving takeover
  history actions. Details in `docs/agents/archive/ownership-reviews/handoff.md`.

## Deliberately deferred, with the reason

- **No leader-facing UI for `restricted_board_scope`.** `PUT /api/household/[householdId]` accepts
  `restrictedBoardScope` (leader-only, validated, 400 on a bad value), but there is no control in
  `HouseholdPage.tsx`. A household cannot switch to a shared board from the UI.
- **`/api/schedules/generate` duplicates `/api/schedules/tick`.** No UI calls it; several tests do.
  It also accepts an arbitrary body `date`, which the tick deliberately refuses — so the two mean
  subtly different things. Pick one and move the tests.
- **The kiosk wallboard rolls over on the UTC day** (`created_at::date = now()::date`), so it flips at
  16:00 in New York. Pre-existing; outside the scheduling paths P2 cleaned up.
- **`GET /api/jobs?listId=`** returns every job in the list with no `isRestrictedSession` gate, where
  the detail route has one. Pre-existing; now inconsistent with the `'own'` promise P7 made.
- **Tag removal from a slate is inert.** `resolveSlateTaskSet` materialises a `slate_tasks` row for
  every tag-matched task with no source marker, and the tags PUT does not delete them — so removing a
  tag leaves its tasks explicit, and the builder posts them straight back. Inherited from P1. A fix
  needs `slate_tasks.is_explicit` (or a cleanup pass) and changes the builder contract.
- **No screenshots.** P8 listed them; the repo has no capture tooling and `docs/quick-start/` predates
  the scheduler. `docs/CHORE_GENERATION.md` says so rather than linking images that do not exist.

## Ownership reviews — recorded after P5, not fixed

- **`reviews.approved_by` is NULL on every `applyReview` approval.** The decider is `reviewer_id`; the plan's §4 note that `approved_by` "always equals `reviewer_id`" is stale. Nothing reads the column.
- **A helper's approval is recorded as `decision_source = 'leader'`.** The column has no helper value (`leader | owner | requester | system`), so the audit label overstates the role even though the authority (`canApprove`) is correct.
- **`reviewed_at` is stamped only for `verify_required` jobs.** The plan's §12 wording ("reviewed_at set" on approval) is verify-only in practice; a review approval of a non-verify job leaves the column alone.
- **The takeover request has no UI caller.** `POST /api/jobs/[jobId]/takeover` is implemented and tested, but no page posts to it — §10 did not list an "ask to take this" button. The queue can render a takeover row; nothing in the app can create one in real use yet.
- **`takeoversExpired` is not rendered.** P4 put the count on `TickResult`/`UnitResult`/`HouseholdDay` and `POST /api/schedules/tick` returns it, but the dashboard's Generate-now message ignores it; `scheduler_runs` has no column for it either.
- **The queue is gated to `canApprove`; the reports completion rate to `canAuthor`.** The queue is for adult parents/helpers, the percentage for leaders only. Both are deliberate; a future surface must not reuse one predicate for the other.
- **An `under_review` job with no pending completion row has no job-page decision button.** The P5 page is row-driven: Approve/Send Back need the review id and go through `applyReview` (O2), so a pre-P1 `under_review` job — or a submit whose review insert failed after the status write — shows only "Waiting…". A leader can still move it with `PUT /api/jobs/[jobId] {status:'doing'}` or complete it directly. A pre-merge data check should create the missing pending row or send the job back once.
- **Open questions from the plan's §15 remain open.** Auto-approved completion cooling-off/digest; a household setting for who decides takeovers (owner/helper vs `canAuthor`); owner reject is deliberately absent; an owner release a leader disagrees with is not expressible; a completion decided mid-review pays the *current* `assigned_to`; credit correction needs a ledger and `done` stays terminal. Do not promise any of these in copy.

## Things that look like bugs but are decisions

- **A missed day is never backfilled.** Generation targets the household's *current* day (D8); a unit
  left over from an outage is `skipped`, and only the most recent missed *occurrence* is caught up per
  slate. Backfilling would create work retirement immediately loses.
- **Reconcile is not in the edit's transaction.** No route holds one (every statement commits on its
  own), `withTx` cannot nest, and reconcile is idempotent by construction. An edit is the **only**
  thing that converges a stale day — neither the tick nor "Generate now" tops up an existing list.
- **`lost` work pays nothing and is never backlogged.** It is closed, not old. Its history row
  (`action = 'lost'`, `details` = reason) is the answer to "where did my chore go".
- **A shared board widens reads, not writes.** Reading someone else's chore is what D13 shares;
  finishing it for them is not.
