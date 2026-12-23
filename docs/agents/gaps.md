# Unverified, deferred, and known-broken

Read this **before planning the next phase**. Nothing here is a regression in shipped behaviour — it
is either unproven, or a decision someone made and wrote down.

## Verified with evidence (observability P5)

- **The tick's claim protocol under real concurrency (SKIP LOCKED)** — verified 8 Dec 2026. Two app
  replicas raced 8 forced ticks over 1000 seeded households: `sum(scheduler_runs.units_done)=1000`,
  every household-day ran exactly once (no duplicates), no `run_units` left `running`, and
  `jobs_created=0`. The proof is `node deploy/loadtest/verify-tick-storm.mjs` against a fresh seed;
  the run is `docs/LOADTEST.md` step 6 and the P5c baseline. PGlite still **cannot** prove this (its
  single serialised connection would pass with the locking clause deleted); the rig's two-replica
  real-Postgres run is the evidence.
- **The seed script's `pg` branch** — verified 8 Dec 2026. Executed
  `AUTH_MODE=dev DATABASE_URL=… node scripts/seed.mjs` against `postgres:17.12-alpine`; it wrote
  4 demo households / 23 members / 12 slates / 17 tasks / 8 jobs / 66 `points_ledger` rows /
  8 `award_periods` / 38 `award_results` / 4 coupons. Still true: the seed writes **no** per-job
  `work` rows, so un-completing a seeded job reverses nothing.

## Unverified — prove or fix these

- **The `/admin/requests` page is still JSX-reviewed only.** Its route and the `requestForensics`
  module under it are integration-tested, but the React page is not covered by the component render
  harness (`src/__tests__/ui/`, per-file happy-dom + Testing Library).
- **`superadmin-session` is signed but has no expiry or rotation.** A leaked cookie stays valid
  until `SUPERADMIN_SECRET` changes (or `SUPERADMIN_PASSWORD`, the fallback) — rotation is a manual
  operator action.
- **Event-loop lag has no p95.** The PASS criterion says p95 < 100 ms, but prom-client exposes only
  `p50/p90/p99/max/mean` gauges, so no threshold was tuned. A 2-min @ 10 rps baseline measured p90
  max **76.35 ms** (under), p99 max **454.03 ms** and `max` **503.32 ms** (over). Measurement only.
- **Pool-wait p95 was 0 everywhere, but a transient `max` of 133 appeared at 25 rps.** Measure at
  sustained higher rates before concluding the pool is not a wall.
- **The points UI has no render tests.** The suite now has a per-file happy-dom + Testing Library
  harness (`src/__tests__/ui/`), but the points components, dark-mode behaviour, leaderboard hiding
  and dialog flows are still checked by reading JSX, not by rendering.
- **The seasons pages, profile wallet and ceremony animation have no render tests.** `/seasons`,
  `/seasons/[id]/ceremony` (podium heights, replay, canvas-confetti, mobile layout), the certificate
  links, the `/profile` redirect and the coupon wallet buttons were checked by reading JSX and by
  `next build`, not by rendering; the new component harness does not cover them yet. Their data paths
  are covered by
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

- **The notifications UI is only partly render-tested.** `NotificationsBell` now has render tests
  (`src/__tests__/ui/notifications-bell.test.tsx`) covering the unread badge, dropdown, optimistic
  read-marking, navigation, and the stale-badge retry on a transient failure; `/notifications`
  now has `src/__tests__/ui/notifications-page.test.tsx` covering mark-read-on-click + navigation.
  The bell's 60s poll interval itself still has no render test. The route beneath them is
  integration-tested.
- **The notifications seed is present (UAT readiness).** `scripts/seed.mjs` writes one
  `job_auto_approved` and one `auto_approval_digest` event per demo household plus inbox rows (one
  leader row read so both states render), and `householdDataStatements()` deletes notifications /
  notification_events on re-seed. Re-runs stay byte-for-byte equal.
- **Plan §4's "a pool job cannot reach `under_review`" is wrong; the code is right.** The legacy
  collection path can submit an unassigned job, and `completeJob` then claims it to the requester
  (or history submitter, or refuses when nobody is identifiable) before P1 reads `assigned_to`. So
  the worker who did the chore is notified. Correct the plan text on its next edit; do not "fix" the
  producer to match the sentence.

## Deliberately deferred, with the reason

- **The first baseline exposes O13's wall, and optimisation is deferred (plan §8).** At 50 rps p95
  passed (72.69 ms) but p99 was 3.59 s, over the < 1.5 s target, and 5xx was 2 (two transient
  container-DNS 500s);
  100/200 rps saturate (88/38 actual rps, client timeouts, no 5xx). This is the measured wall the
  rig exists to find, not a regression. Parallelising units, PgBouncer and the tenant-query overhead
  are post-evidence decisions, deliberately out of this plan.
- **Vercel metrics limitation (O17).** Logs and traces work on Vercel (its OTel ingestion); the
  in-process Prometheus registry is per-instance and frozen between requests, so scrape-based
  metrics do not work there. The scrape model targets the long-running docker/Helm deployment.
  Documented limitation, not code.
- **`prom-client@15.1.3` is upstream-deprecated.** It is pinned per O6 in favour of
  `@prometheus-io/client`; migrate when upstream settles.
- **No committed Grafana dashboard JSON.** The Helm `prometheus.io/scrape` annotations are added so
  operators can scrape `/api/metrics`, but there is no dashboard to import; the Prometheus/Grafana
  capture is per-run and lives under `deploy/loadtest/`.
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
- **`restricted_board_scope` has a leader UI now (UAT readiness).** `BoardScopeControl` sits in
  `HouseholdPage.tsx` (`src/__tests__/ui/board-scope-control.test.tsx`) and saves through the
  existing leader-only `PUT /api/household/[householdId]`.
- **`GET /api/jobs` applies the `isRestrictedSession` / board-scope read gate (UAT readiness).**
  Both `?listId=` and the household-wide list hide other members' work for a restricted session on
  `'own'` and widen on `'household'`, matching `GET /api/jobs/[jobId]`
  (`src/__tests__/p7-backlog.test.ts`).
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
- **The takeover request has a UI caller now (UAT readiness).** The job page renders `TakeoverRequestButton` ("Ask to take this chore") for an open chore assigned to someone else with no pending takeover; it posts `POST /api/jobs/[jobId]/takeover` and refetches (`src/__tests__/ui/takeover-request-button.test.tsx`). `/reviews` remains the decision queue.
- **`takeoversExpired` is rendered in the Generate-now line (UAT readiness).** `formatGenerateNowMessage()` (`src/lib/generateNowCopy.ts`, unit-tested) includes it when positive; `scheduler_runs` still has no column for it.
- **The queue is gated to `canApprove`; the reports completion rate to `canAuthor`.** The queue is for adult parents/helpers, the percentage for leaders only. Both are deliberate; a future surface must not reuse one predicate for the other.
- **An `under_review` job with no pending completion row has no job-page decision button.** The P5 page is row-driven: Approve/Send Back need the review id and go through `applyReview` (O2), so a pre-P1 `under_review` job — or a submit whose review insert failed after the status write — shows only "Waiting…". A leader can still move it with `PUT /api/jobs/[jobId] {status:'doing'}` or complete it directly. A pre-merge data check should create the missing pending row or send the job back once.
- **Open questions from the plan's §15 remain open.** Auto-approved completion cooling-off/digest; a household setting for who decides takeovers (owner/helper vs `canAuthor`); owner reject is deliberately absent; an owner release a leader disagrees with is not expressible; a completion decided mid-review pays the *current* `assigned_to`; credit correction needs a ledger and `done` stays terminal. Do not promise any of these in copy.

## Things that look like bugs but are decisions

- **The rate limiter is per-process, so two replicas have independent buckets.** A user's quota is
  enforced per instance, not globally; that is the deliberate shape until a shared store is needed.
- **Turbopack gives the instrumentation and route graphs separate module instances.** Module-level
  state is not shared across them, which is why `renderMetrics()` collects the process defaults
  lazily as well as at `register()` — otherwise `/api/metrics` renders a different `Registry` copy
  and the `choretle_process_*` series vanish. This is a graph-split workaround, not a bug.
- **`deploy/loadtest/users.json` is plaintext by design and gitignored.** It holds the seeded
  household ids, profile names and PINs for the rig; never paste it into issues, logs or a review.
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
