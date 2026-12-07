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
  It writes an opening `adjustment` ledger row per member so the ledger sum matches
  `points_total`, plus `household_points_settings`, job pricing snapshots and review
  `decision_source`/`decision_role` provenance. It also seeds a **finished season + chained open
  season per demo household** (frozen `award_results` from real ledger rows in that window, one
  Unicorn coupon) — again only the PGlite path has run. It writes **no** per-job `work` rows, so an
  un-completed seeded job reverses nothing; those writes are on the same untested branch.
- **The points UI is JSX-reviewed only.** The suite has no React environment; components, dark-mode
  behaviour, leaderboard hiding and dialog flows were checked by reading JSX, not by rendering.
- **The seasons pages, profile wallet and ceremony animation are JSX-reviewed only.** `/seasons`,
  `/seasons/[id]/ceremony` (podium heights, replay, canvas-confetti, mobile layout), the certificate
  links, the `/profile` redirect and the coupon wallet buttons were checked by reading JSX and by
  `next build`, not by rendering; the plan says so. Their data paths are covered by
  `standings.test.ts`, `certificate.test.ts`, `coupons.test.ts` and the `TestHarness` route tests,
  which is where a regression would show. The certificate itself is server-rendered HTML and *is*
  asserted end-to-end.
- **Migrations 006/007/008 are re-runnable, but every runner skips an already-recorded version.**
  An existing database upgraded across the deploy window needs a manual re-exec (safe) or a parity
  check, so completions made by the old code get their work rows, the non-scoped index and the
  transaction-link backfill.
- **Pre-P5 coverage is lossy.** `points_ledger.covered_by` stores only the *latest* coverer, so
  history whose debit was covered by two different amnesties/forgivenesses before the links existed
  cannot be fully reconstructed. The `008` backfill links only unambiguous pairs and ignores
  dangling `covered_by` rows.
- **Per-review verification fees are uncapped.** A reject/resubmit loop pays the verifier every
  time. The deferred weekly report is the monitoring surface; there is no cap in code yet.
- **`next build` emits three Turbopack warnings.** `src/instrumentation.ts` is compiled into both the
  node and edge graphs, and the edge graph can statically reach `@/db` → `node:fs`. `register()`
  returns before evaluating the import, so it is noise. Attempts to hide the specifier risk the tick
  silently never loading — leave it.
- **Migration 005's partial unique index can fail on a long-lived database.** The legacy
  `POST /api/reviews` allowed stacked pending rows for one job; `create unique index` aborts the
  migration transaction on such a database. Pre-flight duplicates before applying to any dev/demo DB.
  Fresh PGlite/CI is fine.
- **The ownership-reviews plan's §8 premise is still wrong** — `markLostJobs` never reads reviews or
  `UNTOUCHED`, so a pending takeover never pinned a job from tick retirement. P4 must either teach
  retirement about pending reviews or drop the "same tick retires it" claim/test. The §9-vs-§5
  contradiction was resolved on 1 Dec 2026: `UNTOUCHED` ignores the three non-moving takeover
  history actions. Details in `docs/agents/archive/ownership-reviews/handoff.md`.

- **The notifications UI is JSX-reviewed only.** `NotificationsBell`, the `/notifications` page and
  the bell's 60s poll have no React environment to render in; the route beneath them is
  integration-tested, the components are not.
- **The notifications seed is absent.** `scripts/seed.mjs` writes no sample `notification_events` /
  `notifications`, so a freshly seeded dev bell is empty until the tick auto-approves something.
- **Plan §4's "a pool job cannot reach `under_review`" is wrong; the code is right.** The legacy
  collection path can submit an unassigned job, and `completeJob` then claims it to the requester
  (or history submitter, or refuses when nobody is identifiable) before P1 reads `assigned_to`. So
  the worker who did the chore is notified. Correct the plan text on its next edit; do not "fix" the
  producer to match the sentence.

## Deliberately deferred, with the reason

- **Notification retention/pruning is not implemented.** `notification_events` and
  `notifications` grow without bound, and the partial dedupe index does not shrink on its own. The
  sweep belongs in the tick (e.g. delete read inbox rows older than ~90 days, then events with no
  remaining inbox rows); keep the two sides in step, because the inbox route joins events while
  `unreadCount` counts `notifications` alone.
- **A retried household-day keeps the first digest count.** The digest is deduped on
  `digest:<localDate>` (N7), so if the day is split across a retry and the second run auto-approves
  more work, no second digest is sent and the published count undercounts the final total. Per-worker
  `job_auto_approved` notices and the ledger stay exact. A "final total" digest would need an update
  mechanism, not `ON CONFLICT DO NOTHING`; the plan's dedupe semantics accept the miss.
- **`registry.defaultAudience` is not read.** The publisher always takes an explicit audience, so the
  field is plan §3 config with no consumer today. Kept because the plan names it; wire it up if a
  producer ever omits its audience.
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
- **Season edit powers are not expressible.** A leader cannot shorten, merge or re-date a season; a
  `season_length_weeks` change applies only from the next boundary, and a closed season is history
  (seasons plan §8, S5).
- **Badge catalog beyond the six live medals stays deferred.** The medals are the lifetime axis; a
  broader catalogue is its own design pass.
- **External notification channels remain the notifications plan's P4**, not this work. The in-app
  inbox is the channel today.

## Ownership reviews — recorded after P5, not fixed

- **`reviews.approved_by` is NULL on every `applyReview` approval.** The decider is `reviewer_id`; the plan's §4 note that `approved_by` "always equals `reviewer_id`" is stale. Nothing reads the column.
- **A helper's approval records the decider and role separately.** `decision_source` is the
  decider's user id (NULL for system) and `decision_role` is the display label
  (`leader | helper | owner | requester | system`), so the earlier "helper labelled `leader`"
  concern no longer applies. Nothing should read `decision_source` as a role.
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
- **`shouldGenerateList` floors a day at the slate's *UTC* creation day.** So a slate created in the
  evening west of UTC is not due until the next local day, and one created early morning east of
  UTC can miss a cadence slot. The tests document this as intended; do not "fix" it without a
  generation-plan decision. `src/lib/awards/close.test.ts` now pins the seeded slate's `created_at`
  to local midnight because the old hunk created it at `new Date()` and failed after 00:00 UTC.
- **A closed season is never rewritten.** Ledger corrections after the close land in the open
  season; certificates and the ceremony read the frozen `award_results`. This is S5/S11, not a bug.
- **The certificate uses the ceremony's gate** (`showCompetitive` + `awardsEnabled`). The plan names
  standings, ceremony and podium; a certificate is the same ranked material, so it is no looser.
- **Leader coupons count `assignment_events`, not fees, with no backfill.** One coupon per five
  assignment actions, self-assignments included; events exist from migration 012 forward.
- **A certificate survives the member leaving the household.** It renders from `award_results`
  only (S11); the running-balance line is the one live-membership dependency, so a departed member
  gets the certificate without that line. The ceremony reads the roster with `suspendTenant` for
  the same reason — the frozen snapshot, not today's membership, decides who was in the season.

## Points economy — settled behaviours, not bugs

- **A verification fee is paid only through `PUT /api/reviews`** (`viaReviewEndpoint`). A direct or
  automatic completion pays no verification fee, even on a `verify_required` job.
- **A pool job never reaches `under_review` or `done` while unowned.** Completion auto-claims and
  re-prices it to the completer, and a leader must pick an assignee explicitly (409 otherwise).
- **An unclaimed loss pays the human assigner, not nobody.** There is no worker to penalise.
- **The verifier un-completion penalty needs both switches** (un-completion and the verifier
  penalty); the worker penalty follows only the un-completion switch.
- **The worker penalty applies only when the undone cycle actually paid a `work` row.** Cycles that
  paid nothing are reversed without a penalty.
- **`reviewed_at` is cleared on un-completion.** It marks the finished cycle; the next cycle starts
  without it.
- **Auto-forgiveness covers only the new debit row**, not older debt of the same type.
- **`leaderboard_enabled` folds down while points are off, but the stored choice survives.** Turning
  points back on restores the leader's setting; the folded value is never persisted.
- **Destructive points-off deletes the household's ledger, links and totals and keeps config.**
  Re-enabling starts every member at 0; jobs, snapshots and history outside the ledger remain.
- **Points-off keeps `assignment_events`, so pending leader-appreciation credit survives the reset.**
  Coupons count assignment actions, not fee ledger rows (P1 ruling: record at assignment time), so
  the old "points-off wipes pending coupon credit" behaviour is deliberately gone. Already-issued
  coupons and closed-season `award_results` were never touched by points-off.
