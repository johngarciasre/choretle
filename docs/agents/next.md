# Next work, in priority order

Planning notes. `STATUS.md` says where things stand; this file says what to do next and where the
seams already are.

## Design pass (PR #21), Kiosk PIN pad (PR #20) & PR #22–#26 follow-ups

Merged to `main` through `32ec1c0` (PR #22 `593af2c` docs/`test:fast`, PR #23 `e76653d` UAT
walkthrough defect fixes & `instrumentation.node.ts` split eliminating the 3 Turbopack edge
warnings, PR #24 `d4f1962` QR tablet pairing & board transition guards, PR #25 `9ecc7a8` modern web
guidance cleanup, PR #26 `32ec1c0` larger emoji PIN keys). None of these blocks anything.

- **Clean up 32 non-blocking ESLint warnings** (mostly `react-hooks/set-state-in-effect`). Lint
  reports `0` errors; `next build` now emits `0` warnings.
- **Re-run `test:tz:utc` / `test:tz:east` on merged `main`** if desired (already green in all four
  timezones on `025e3ca` before the polish commit `bf88b20` and PR #20–#26 merges).

## Observability (P0–P6) follow-ups

Shipped on `feat/observability`, merged to `main` at `ae7bf8e`; none of these blocks anything. The
reasons are in `gaps.md`.

- **Set production sampling.** The rig runs at 100% (`OTEL_TRACES_SAMPLER` unset). At 1000
  households the operator should set `parentbased_traceidratio` + `OTEL_TRACES_SAMPLER_ARG`
  (1–10%) per T5 — env only, no code change, documented in `.env.example`.
- **A committed Grafana dashboard JSON (optional).** P6 added the Helm `prometheus.io/scrape`
  annotations but shipped no dashboard; a versioned one would make the run reproducible.
- **Investigate the 50-rps p99 tail (13.86 s during the VU ramp) and the 100/200-rps wall.**
  Only after evidence, per plan §8 — parallelising units, PgBouncer, etc. are post-evidence
  decisions; the first baseline is the measured wall, not a regression.
- **Measure pool-wait at sustained higher rates.** p95 was 0 everywhere, but a transient max of 133
  appeared at 25 rps; do not conclude the pool is safe until it is measured under a sustained load.
- **`prom-client` deprecation.** `15.1.3` is pinned per O6 in favour of `@prometheus-io/client`;
  migrate when upstream settles.
- **`superadmin-session` expiry/rotation.** The cookie is signed but never expires or rotates; a
  leaked one is valid until the secret changes.
- **The `/admin/requests` page has no render test.** It is JSX-reviewed; the route and
  `requestForensics` module under it are integration-tested. The component render harness now exists
  (`src/__tests__/ui/`, happy-dom + Testing Library) but does not cover this page.
- **Keep `.env.example` current now that it is tracked.** It is the sanitized template
  (placeholders only) by human decision, 8 Dec 2026; real env files stay ignored.
- **The load rig is runnable against a cloud target via `BASE_URL`.** Every scenario is
  `BASE_URL`-parameterized; `docs/LOADTEST.md` has the runbook and the rig variables.

## 1. Notifications — shipped; the follow-ups below

**P0–P3 shipped on `feat/notifications`, merged to `main` at `5035c0f`.** The plan is archived at
`/home/fezzik/.opencode/plan/archive/notifications-plan.md`; the session handoff is
`docs/agents/archive/notifications/handoff.md`. It answered the channel question: the **in-app
inbox** now. **P4 (external delivery) was closed out unbuilt** on 6 Dec 2026 and remains its own
design pass; its sketch is archived-plan §6. The digest audience resolves to **leaders**.

The delivery mechanism it rides on:

- `markLostJobs()` in `src/lib/retirement.ts` auto-approves through `completeJob()` and writes a
  `job_history` row with `action = 'auto_approved'` and a reason that names the cause.
- `run_units` / `scheduler_runs` already carry `jobs_auto_done` per household per day, so the count
  exists without querying.
- The bus is P0's `src/lib/notifications/notify.ts` → `publishNotification()`; the digest is one
  publish call at tick end, deduped per local date.

### Notifications follow-ups (P0–P3 merged at `5035c0f`)

Open after the merge; none blocks anything. The reasons are in `gaps.md`.

- **P4 is a separate design pass, not started, and was closed out with the plan** (6 Dec 2026).
  `notification_deliveries` outbox, webpush/chat adapters, and per-user channel preferences are
  sketched in the archived plan §6; none of it is approved work yet. The event/inbox split exists
  to make it additive.
- **Later producers are one call each, none promised:** review decided, chore assigned, chore lost,
  takeover requested, un-completion, points forgiveness. Each needs a publish call + a test; the bus
  does not change.
- ~~**No sample notifications in the seed.**~~ Done on `uat/readiness`: the seed writes
  `job_auto_approved` + `auto_approval_digest` rows per demo household and deletes them on re-seed.
- **The UI has partial render coverage.** The bell and `/notifications` page now have render tests
  (`src/__tests__/ui/notifications-bell.test.tsx`, `notifications-page.test.tsx`); the bell's 60s
  poll interval still has none (see `gaps.md`).

### Carried out of the merge review (6 Dec 2026)

Found reviewing `feat/notifications` before it merged to `main` (now `5035c0f`). None blocked it;
the first is the one most likely to bite a user.

- ~~**The bell hides itself for up to 60s on a transient fetch error** (`NotificationsBell`).~~
  Done on `uat/readiness`: the bell keeps its stale badge on a transient fetch failure and retries.
- ~~**`/notifications` never marks an item read on click** — only the bell does.~~ Done on
  `uat/readiness`: clicking an item marks it read and navigates.
- **`notifications/inbox.ts` and `relativeTime.ts` have no direct tests.** The route is covered
  end-to-end; these two modules are not.
- **The job-page `under_review` review-action wiring still has no render test.** `/notifications`
  (`src/__tests__/ui/notifications-page.test.tsx`) and `/jobs/[jobId]`
  (`src/__tests__/ui/p2-playboard-chores.test.tsx`, `takeover-request-button.test.tsx`) now have
  render tests. The `under_review` button logic was extracted to `completionReviewActions()` in
  `src/lib/reviewCopy.ts` so it *is* testable, and the job page's load states live in
  `src/lib/jobLoadState.ts` for the same reason — but the React wiring between `under_review`
  actions and the DOM is still review-by-reading.
- **`git log` note:** the four demo-session commits were rebased after their first review, so the
  earlier `.reviews/` report for `feat/notifications` describes a superseded version of the
  review-button fix (it recommended Send Back; §6 makes Withdraw correct). Read the code, not that
  report.

## 2. `memberships.role` → leader/helper authority sweep (D26)

The vocabulary still says `parent` / `child` in places where it means something else. Every module
added since P2 already avoids the problem — they test `canAuthor()` and `isRestrictedSession()` — so
this is mostly **deleting old reads**, not re-plumbing new ones.

Deferred surface, enumerated in the plan's §2:

- the check constraints on `memberships.role` and `sessions.kind`;
- ~~the Parent/Child toggle in `src/app/household/HouseholdPage.tsx`;~~ replaced in P5 with a
  3-role `Select` + `ConfirmDialog`;
- the role redirect in `src/app/auth/signin/page.tsx`;
- `docs/KID_AUTH_SPEC.md`.

**Do not start this without reading** the plan's "Role vocabulary and account shape" section: three
independent axes (authority, credential, PII policy) and the PIN-plus-restricted-PII account shape
**stays** — it is a classroom and housemate shape, not a child shape.

## 3. Cheap correctness wins, if you want a short session

- ~~Gate `GET /api/jobs?listId=` on `isRestrictedSession` like the detail route.~~ Done on
  `uat/readiness` (both `?listId=` and the household list).
- ~~Add the `restricted_board_scope` control to the household settings page.~~ Done on
  `uat/readiness` (`BoardScopeControl`).
- Fold `/api/schedules/generate` into `/api/schedules/tick` and move its tests.

## 3b. UAT hardening follow-ups (merged at `3293ed3` → `uat/readiness` → `main`)

- **Extend the component render harness** (`src/__tests__/ui/`, now 17 files covering Front Door,
  Playboard, Command Mode, kiosk PIN pad/profiles/idle guard, notifications, board scope, takeover
  requests, UAT walkthrough defects, and IME-safe `MemberBoostInput`) to the remaining untested surfaces: `/admin/requests`, the bell's 60s poll,
  job-page `under_review` review actions, and deep ceremony/wallet/points-off dialog interactions.
- **Coverage baseline is measured, not enforced.** After `uat/readiness` merged to `main`:
  `npx vitest run --coverage` reports 77.96% statements / 70.92% branches / 81.17% functions /
  81.71% lines; add an npm script and thresholds once the team agrees on the floor.
- **UAT readiness shipped** — merged to `main` (fix at `421fbbb`); see `docs/UAT.md` for the
  runbook, scenario pack and known limitations.

## 4. Review queue follow-ups (after P5)

The queue is now real; these are the seams left open, detailed in `gaps.md`:

- ~~**No UI calls `POST /api/jobs/[jobId]/takeover`.**~~ Done on `uat/readiness`: the job page has
  an "Ask to take this chore" button; `/reviews` remains the decision queue.
- **The helper decision label is `decision_role`.** The role label now carries `leader | helper |
  owner | requester | system`; `decision_source` is the decider's user id. Do not read one as the other.
- **`reviews.approved_by` is always NULL** on `applyReview` approvals; the decider is `reviewer_id`. Decide whether to drop the column or backfill it before anyone reads it.
- **`reviewed_at` is verify-only.** If approval of any submitted job should stamp it, change `completeJob()`, not the review writer.
- ~~**`takeoversExpired` has no surface.**~~ Done on `uat/readiness`: the dashboard's Generate-now line includes it when positive.
- **Open policy questions** (plan §15): cooling-off/digest for auto-approvals, a household takeover-decider setting, owner reject, an owner release a leader disagrees with, and credit correction. None is promised by the current copy.

## 5. Points economy follow-ups (after P5)

P5 leaves these open; the reasons are in `gaps.md`:

- **Surface transaction links in the profile/activity UI.** `previous_transaction_id` and
  `points_ledger_links` are written and backfilled, but the UI lists ledger rows, not causality.
  Show "reversed", "covered by amnesty", and the debit a forgiveness offset.
- **Decide and implement a verification-fee cap.** Per-review fees are uncapped today; loop farming
  is monitored only by the deferred weekly report. Use that report as evidence before choosing a
  rate or cap.
- **Keep the seed's `pg` branch exercised.** It seeds the ledger, settings, snapshots and
  provenance; P6 verified it against `postgres:17.12-alpine` (see `gaps.md`), so keep it in the
  smoke path.
- **Archive the plan and handoff once merged.** `/home/fezzik/.opencode/plan/points-economy-plan.md`
  is still live; move it to `plan/archive/` and add the phase map to `docs/agents/archive/` after
  the merge, not before.
- **Awards/notifications/certificates are no longer deferred.** The seasons & awards plan shipped
  them (period net vs running balance, coupon eligibility, certificate format, ties, in-app
  notifications). The superseded stub is archived at
  `/home/fezzik/.opencode/plan/archive/points-awards-notifications-stub.md`; external notification
  channels remain the notifications plan's P4.

## 6. Seasons & awards — post-merge follow-ups (merged to `main` at `defacc2`)

P0–P5 are implemented, reviewed, final-reviewed and merged. The plan and stub are archived;
the handoff is `docs/agents/archive/seasons-awards/handoff.md`. Nothing below blocks anything.

- **Preference cleanups from the final review.** Three copies of the S3 comparator (`close.ts`
  inline, `standings.ts` exported, `seed.mjs`); `CloseSeasonResult.resultRows`/`couponRows` have no
  readers; the two seasons pages duplicate `MONTHS`/`formatDayKey`/`formatRange`/`Avatar`; `/profile`
  fetches `/api/auth/me` twice. All are contained by tests or purely cosmetic.
- **The certificate gate is the ceremony gate** (`showCompetitive` + `awardsEnabled`). The plan's S8
  names standings, the ceremony and the podium, not the certificate; gating it with them is the
  narrow reading used here. Revisit only if a member should see their own certificate while
  competitive surfaces are off.
- **The UI has only partial render tests** (see `gaps.md`); `src/__tests__/ui/p3-playboard-seasons-profile.test.tsx`
  covers `/seasons` and `/seasons/[id]/ceremony` error states and `/profile/[id]`, while podium
  heights/ceremony animation, the coupon wallet, the `/profile` redirect and certificate links are
  still JSX-reviewed. The certificate HTML and every data path are asserted by route/unit tests.
- **The seed's `pg` branch is now exercised.** P6 ran it against `postgres:17.12-alpine` (see
  `gaps.md`); before that the demo seasons (finished S1 + open S2, frozen results, Unicorn coupon)
  were smoke-tested on PGlite only.

## Out of scope for this codebase, deliberately

Teams, swap meet integration, slate deletion/archival, foreign keys. They each need their own design
pass; do not fold them into a planning session for the above.

External notification channels are **not** in this list: the in-app inbox shipped (notifications
P0–P3) and P4 external channels was closed out unbuilt. It needs its own design pass; do not fold
it into a planning session for the above.
