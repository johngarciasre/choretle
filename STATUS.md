# Status — read this first

The live work state. `AGENTS.md` holds what stays true; this file changes every session.

**PR #22–#26 merged to `main` (28–29 Dec 2026 UTC, `593af2c` → `32ec1c0`).**
- **PR #22** (`593af2c`, `docs/post-design-pass-status`): updated `STATUS.md`, `gaps.md`, and
  `next.md` after PR #20/#21 and added the `npm run test:fast` commit-time script (documented in
  `AGENTS.md`).
- **PR #23** (`e76653d`, `fix/uat-walkthrough-defects`): resolved live 10-script UAT walkthrough
  defects (`verify_required` propagation through `resolveSlateTaskSet`, `generateForSlateDay`,
  `reconcileSlateToday`, and `POST /api/jobs`; `Require verification on completion` switch and
  `step={1}` on `/tasks/new` and `OneOffChoreForm`; non-leader `GET /api/household/join` and
  `Configure Tasks & Tags` guards on `HouseholdPage` and `SlatesPage`; read-only peer Kanban cards
  for restricted sessions; `assignment_reversal`/`verification_reversal` netted in `helperEarnings`
  on `/api/profile/[id]`; UTC-midnight date formatting on `/dashboard`), and split Node-only
  instrumentation into `src/instrumentation.node.ts` to eliminate all 3 Turbopack edge warnings in
  `next build` (`0` warnings).
- **PR #24** (`d4f1962`, `feat/tablet-pairing-rebased`): added QR tablet pairing
  (`db/migrations/016_device_pairing.sql`, `POST /api/auth/enroll/pair`,
  `POST /api/auth/enroll/pair/approve`, `reason` payloads on `POST /api/auth/enroll/consume`,
  `/enroll/device`, `/enroll/approve`, shared `src/components/QrCode.tsx`, `/auth/signin` link,
  route-label table `125` → `127`), `KanbanBoard` transition guards (non-draggable `done` cards and
  no-op same-column drops), plain-HTTP LAN `copyText()` fallback in `HouseholdAccessPanel`, and
  multi-cookie forwarding in `TestHarness`.
- **PR #25** (`9ecc7a8`, `chore/modern-web-guidance-cleanup`): applied modern web guidance cleanups
  (IME-safe `Enter` handling in `MemberBoostInput`, `AbortSignal.timeout` on `/jobs/[jobId]`, and
  immutable `.toSorted()` across 7 array sites).
- **PR #26** (`32ec1c0`, `feat/larger-emoji-pin-keys`): enlarged non-compact picker emoji PIN keys
  in `src/components/PinKeypad.tsx` from `text-3xl` to `text-4xl leading-none sm:text-5xl` (keeping
  `compact` modal keys at `text-2xl`).
Verified on `main` (`32ec1c0`): **1361 tests across 139 files** (`America/Los_Angeles`, 70.34s);
lint `0` errors (`32` warnings); `next build` clean (`0` warnings, 74/74 pages,
`ƒ Proxy (Middleware)`). `production` untouched.

**UI/UX design pass (P0–P5 + polish) & kiosk PIN pad UX merged to `main` (28 Dec 2026 UTC, PR #21 at `e32ab26`, incorporating PR #20 at `51a9c86`).**
Implemented the split-personality design pass (Playboard Mode for kid/PIN surfaces, Command Mode for
leader authoring, and Front Door public/auth flows) across six committed phases with failing-first
tests: **P0** (`ae5864f`) AA 3-tier color tokens and `data-household-theme` engine (`globals.css`,
`statusColor.ts`, `avatar.ts`, `/api/auth/me` theme/tz, `AuthSessionProvider`), shared UI primitives
(`Input`/`Textarea`/`Select`/`FormField`/`Switch`/`Modal`/`ConfirmDialog`/`Toast`/`Tabs`/`SegmentedControl`/`Avatar`),
and responsive `NavBar`/`PageShell` (`pb-24` for PIN sessions); **P1** (`07c9bd3`) exact `/` public
landing in `src/proxy.ts`, accessible `/auth/signin`, Strict-Mode-safe `/enroll`, and tablet-aware
`use-auth-redirect.ts`; **P2** (`a26d8a6`) Playboard `/profiles`, `/jobs` ("Today's Mission"),
`/my-jobs` ("Household Board"), `KanbanBoard`, `/jobs/[jobId]`, `PhotoCarousel`/`PhotoUploadModal`,
and `IdleGuard`; **P3** (`cb34d51`) Playboard `/profile/[id]` (`!canAuthor` PUT guard + TZ-safe
7-day chart using `schedule.ts` helpers), `/profile`, `/seasons` podiums, `Leaderboard`, and AA
printable `certificate.ts`; **P4** (`d328bd6`) Command `/dashboard`, `/reviews` (points + takeover
names), `/reports` (D12 pills + household-TZ defaults), server `redirect()` pages for legacy
`/dashboard/{tasks,rotations,profile}` and `/household/[slug]`, and honest `/swap-meet` stub;
**P5** (`025e3ca`) Command authoring across `ScheduleEditor`, `/tasks`, `/tasks/new`, `/tasks/[taskId]`,
`/slates` (PUT coalescing, unlocked 0-tag builder, `Modal`/`ConfirmDialog`), `/rotations` &
`RotationBoard`/`AssignmentCard` (removed mock fallback, Helpers section, touch reorder), and the
5-tab `/household` hub (removed DEBUG auth skip, theme swatch picker, 3-role `Select` + `ConfirmDialog`,
progressive-disclosure `PointsSettingsSection`, `canAuthor`-gated `HouseholdAccessPanel` with copy
toast and PIN keyboard shortcuts, `MemberBoostInput` validation, and zero `alert()`/`confirm()`);
**Live walkthrough polish** (`bf88b20`) D12 segmented progress bar and circular `.dot` legend on
`/dashboard` Active Task Lists (leaving `statusColor.ts` intact: green `todo`, orange `doing`, amber
`under_review`, coral `done`, gray `lost`), deduplicated `<Star />` icons inside
`<Badge status="points">` (`/profile/[id]`, `/jobs`, `/dashboard`), and pill `<Switch>` toggles in
`PointsSettingsSection` (`Full forgiveness` visually OFF / `aria-checked="false"`).
**PR #20 (`fix/kiosk-pinpad-ux`, `51a9c86` / `901e29c`)** landed alongside it and was merged in via
`02918be`: 10-emoji phone keypad (`PinKeypad`, `pin-emoji.ts`), louder picker auth notice
(`picker-notice.ts`), updated `IdleGuard` copy, and corresponding UI tests (`profiles-page`,
`idle-guard`, `household-access-panel`, `uat-fixes`).
Verified on merged `main` (`e32ab26`): **1339 tests across 134 files**, green in both
`America/Los_Angeles` and `Asia/Tokyo` (previously all four timezones on `025e3ca`); lint `0` errors
(`31` warnings); `next build` clean (70/70 pages, 3 known Turbopack edge warnings +
`ƒ Proxy (Middleware)`); live browser walkthrough on `feat/design-pass` confirmed zero console/network
errors across `/`, `/auth/signin`, Command Mode, and Playboard Mode.
Follow-ups tracked in `docs/agents/next.md`: `UTC`/`Australia/Sydney` can be re-run on merged `main`
if desired, and ESLint still has 31 pre-existing/non-blocking warnings (mostly
`react-hooks/set-state-in-effect`). `production` untouched.

**UAT readiness polish on `fix/uat-readiness-polish` (25 Dec 2026 UTC, on top of `bc590b5`).**
Fixed remaining UAT defects with failing-first tests: preserved `cs-device` on sign-out unless
`clearDevice: true` while clearing `webserversudo-session` and `ch-household`; gated `NavBar` links
on `canAuthor`/`canApprove` (adding `/reviews` for leaders and helpers, hiding authoring/Settings
from `tablet_adult` PIN sessions, routing PIN sign-out to `/profiles`); replaced the dead
`/profile/[id]/history` link with an inline completions toggle; fixed invalid bare Tailwind v4
color tokens (`Badge`, `ScheduleEditor`, `PhotoCarousel`, `tasks/[taskId]`, `my-jobs`, `reports`,
`admin/requests`); split `EXACT_PUBLIC_API_ROUTES` in `src/proxy.ts` for `/api/internal/tick`,
`/api/admin/requests`, and `/api/metrics`; fixed RFC 6265 attributes on `webserversudo-session`;
reset sign-in rate-limit attempts on successful Supabase sign-in; pinned `search_path = public, pg_temp`
on `public.record_assignment_event()` (`db/migrations/015_fix_function_search_path.sql`); and pinned
`slates.created_at` in `o3-lib-logs.test.ts` so post-`00:00 UTC` runs stay deterministic. Suite:
**1291 tests across 124 files**, green in all four timezones (`America/Los_Angeles`, `Asia/Tokyo`,
`UTC`, `Australia/Sydney`); coverage `77.62%` / `69.19%` / `79.94%` / `81.30%` (denominator grew
with newly render-tested `profile/[id]/page.tsx` and `Badge.tsx`); lint `0` errors; `next build`
clean (3 known Turbopack edge warnings + `ƒ Proxy (Middleware)`). `production` untouched.

**UAT pre-flight fixes & Go/No-Go gate rehearsed on `fix/uat-blockers` (24 Dec 2026, on top of `6ba2823`).**
A fresh Postgres 17 rehearsal, live browser golden-path walkthrough, and production-mode auth audit
caught and fixed critical external-UAT blockers plus UI defects: moved `proxy.ts` → `src/proxy.ts`
so Next.js 16 actually compiles and executes `Proxy (Middleware)` alongside `src/app/` (restoring
`x-request-id` minting, forged `x-user-id` stripping, and production Supabase session forwarding);
added `/auth/signin` to `PUBLIC_ROUTES` (fixing an infinite 307 redirect loop in production mode);
moved `/api/auth/me` and `/api/kiosk/*` to optional-auth routing; wired Supabase `Set-Cookie`
propagation in `src/lib/supabase.ts`, `src/proxy.ts`, and `signin`/`signup`/`signout` (plus
`requiresEmailConfirmation` handling); resolved `auth_identities` in `POST /api/auth/websudo` and
added `Max-Age=0` on websudo signout; fixed the invisible `warning` button (`bg-red` → `bg-amber-600`),
`/dashboard` links (`/slates`, `/my-jobs`), `under_review_count` display, `useAuthRedirect` and
`/dashboard` signed-out redirects, `NavBar` sign-out target, ceremony podium heights/pluralization,
and the `metrics.test.ts` histogram-bucket flake. Suite: **1281 tests across 123 files**, green in
all four timezones (`America/Los_Angeles`, `Asia/Tokyo`, `UTC`, `Australia/Sydney`), lint `0` errors,
`next build` clean (3 known Turbopack edge warnings + `ƒ Proxy (Middleware)`). Walkthrough logged in
`docs/UAT.md` §6. `production` untouched.

**UAT readiness merged to `main` (24 Dec 2026, on top of `7dca4f6`; fix at `421fbbb`).** It closes
the UAT-blocking gaps and adds the runbook: the leader-only `restricted_board_scope` control in
household settings, the same restricted-session read gate on `GET /api/jobs` (list and
household-wide), the job page's "Ask to take this chore" button, `takeoversExpired` in the
Generate-now line, `/notifications` marking items read on click, the bell keeping its stale badge
on a transient fetch failure, and sample seed inbox rows. New tests: `board-scope-control`,
`takeover-request-button`, `notifications-page`, a bell retry case, a `GET /api/jobs` scope case,
`generateNowCopy` and a board-scope prop-sync regression case; the suite is **1267 tests across 120 files**, green in all four timezones,
coverage 77.96% / 70.92% / 81.17% / 81.71%, build clean, lint 0 errors. The runbook, scenario pack
and known-limitations list are in `docs/UAT.md`; `docker-compose.yml` now passes observability and
superadmin env through. `production` untouched; `main` (with `7dca4f6` and this merge) is pushed to
`origin/main`.

**UAT hardening merged to `main` at `3293ed3` (22 Dec 2026).** It fixes websudo cookie verification
(split the signed payload at the *last* dot so emails in the JSON do not truncate it; validate the
payload and 64-hex signature shape; await the membership DB lookup), adds integration tests for auth
profiles, household invites/photo deletion, member PINs and websudo, and adds the first React
component render tests (sign-in page, household access panel, notifications bell) using per-file
`// @vitest-environment happy-dom` + Testing Library while the global environment stays `node`.
Vitest now discovers `.test.{ts,tsx}`, pins `AUTH_MODE=dev` in `vitest.config.ts` (production-mode
cases stub it explicitly), and `@vitest/coverage-v8` is installed for `npx vitest run --coverage`
(report in `coverage/`, gitignored). The suite is **1254 tests across 116 files**, green in
`America/Los_Angeles` and `Asia/Tokyo`; `npm run build` is clean apart from the three known
Turbopack warnings. Coverage baseline: **77.85% statements, 70.70% branches, 80.90% functions,
81.52% lines**. `production` is untouched.

**As of 5 Dec 2026 (UTC):** the points economy **P0–P5 is complete, reviewed and merged to `main`**
(`95deff9`); `production` is untouched. It ships the
ledger as the source of truth (`points_total` is a cache rebuilt from it), optional points with
per-user adjustments and per-member boost, completion/loss/verification fees, loss and
un-completion penalties, negative balances with amnesty/forgiveness, un-completion cycles,
household settings including the destructive points-off reset, the UI, and transaction links. The
ownership/reviews work in the history below is merged to `main` (`b76c75e`) and remains shipped
context, not this change set.

**Observability (P0–P6 complete, whole-branch final review cleared 8 Dec 2026, merged to `main` at `ae7bf8e`):** P0 audited
every server log site against the O3 privacy policy and fixed the violations — no
user/household/resource ids in log payloads, raw pg errors replaced by the safe
`{ err: String(err), stack }` shape (never `detail`/`hint`/`where`), the id dropped from the
`GenerationError` text, and the client sign-in payload log replaced by `summarizeAuthResponse()`.
P1 ships the O1 NDJSON logger (`message`, string `level`, ISO `timestamp`, `service`/`env`,
`LOG_LEVEL`, test-injectable destination), the `logRequestError` funnel with the pg-error sanitizer,
the `onRequestError` uncaught-error hook behind the nodejs guard, and middleware-minted
`x-request-id` forwarded and echoed on public and protected paths; the two `console.*` bypasses now
route through the logger. P2 persists the request id: migration `013_request_ids.sql` adds
`request_id` and its index to `job_history`, `points_ledger`, `reviews`, `notification_events` and
`notifications` (plus the four reverse-lookup user indexes); every insert stamps
`currentRequestId()`, with tick work stamping `tick:<runId>`; the superadmin cookie is now
HMAC-signed (`SUPERADMIN_SECRET`, falling back to `SUPERADMIN_PASSWORD`), the auth route is
reachable in production, and `GET /api/admin/requests` + `/admin/requests` resolve a request id (or
a member) to rows and names on the owner connection, gated by that signed cookie. P3 adds Prometheus
metrics on a dedicated `prom-client` registry: `withRoute` wraps all 125 route exports with the
frozen labels (no pathnames), the pg/PGlite drivers time every query as `tenant|owner|tx`, the pg
pool exposes scrape-time gauges, the tick records duration/outcome/in-flight series,
`GET /api/metrics` is public on an exact middleware path, and `choretle_process_*` defaults are
collected behind the nodejs guard. P4 adds OpenTelemetry tracing: `registerOTel` with the pg
instrumentation, nodejs-guarded and opt-in (`TRACING_ENABLED=1`, inert under vitest and
`next build`), layered on Next's own request/handler spans; a `withSpan` helper (no-op when off,
ended in `finally`, nested parent/child); a `choretle.tick` → `choretle.household-day` waterfall
carrying only `run_id`, `unit_id`, the local date and outcome counts; and a pino mixin that stamps
`traceId`/`spanId` on every line with an active span. The A6 OTel pins and the accepted peer
conflict are in `.npmrc`/the plan. P5 builds the pressure rig: `scripts/loadseed.mjs` (1000
households / 3,999 members / 7,499 jobs / 1,000 picker sessions in ~27 s on real Postgres,
idempotent and non-destructive; the demo seed's `pg` branch was also executed once), the
`deploy/loadtest/` k6 scenarios plus the pinned Prometheus/Grafana/Jaeger/k6 compose stack, and
`docs/LOADTEST.md` with the first baseline. P6 records the evidence and docs: the two long-standing
`gaps.md` items are now **verified with numbers** — the tick's real-concurrency `SKIP LOCKED` proof
(8 forced ticks across two replicas over 1000 seeded households: `sum(units_done)=1000`, every
household-day exactly once, no duplicates or `running` units, `jobs_created=0`) and the demo seed's
`pg` branch (executed against `postgres:17.12-alpine`: 4 households / 23 members / 12 slates /
17 tasks / 8 jobs / 66 ledger rows / 8 `award_periods` / 38 `award_results` / 4 coupons). Known
limitations are recorded in `gaps.md`: `/admin/requests` is JSX-reviewed only, Vercel's
per-instance metrics (O17), the upstream-deprecated `prom-client` pin (O6), `superadmin-session`
has no expiry/rotation, event-loop lag has no prom-client p95 (measured p90 max 76.35 ms, p99 max
454.03 ms, max 503.32 ms in a 2-min baseline), a transient pool-wait max of 133 at 25 rps, the
per-process rate limiter, and the 50-rps p99 / 100–200-rps wall that is O13's measurement, not a
regression (optimisation deliberately deferred, plan §8). `.env.example` is now tracked (sanitized
template, placeholders only) with the observability keys, and the Helm defaults add the
`prometheus.io/scrape` annotations. Baseline actuals: 50 rps p95 72.7 ms PASS, p99 3.59 s FAIL,
error 0.01%, two transient container-DNS 5xx; 100/200 rps saturate (88/38 actual rps, client
timeouts, no 5xx); 30-min soak flat (RSS 128→189 MiB, 0 errors, pool-wait p95 0); tick storm on two
replicas: 1,000 household-days done exactly once, no duplicates, `jobs_created=0`, ~5.45 s per
replica. The rig exposed and P5 fixed a production-only bug: Turbopack's separate
instrumentation/route graphs gave `collectDefaultMetrics` a different `Registry` from `/api/metrics`;
`renderMetrics()` now collects lazily (regression-tested). The route-label table is 125 labels (the
P2 admin route and P3 metrics route are the post-P0 additions); the T2 span policy and tool pins are
in `docs/agents/observability-vocabulary.md`. Reviewers' gates: P0 1124/94, P1 1139/98, P2
1181/104, P3 1198/108 plus review-fix cases, P4 1211/109 plus one review-fix case, P5 1213/109,
P6 docs-only (no code, no new tests), all green in `America/Los_Angeles` and `Asia/Tokyo`; build
clean apart from the three known Turbopack warnings. The final test count on the branch is
**1213/109** on the branch at merge time. `production` is untouched.

**Notifications (P0–P3) merged to `main`** at `5035c0f` (fast-forward from `feat/notifications`).
The plan is archived at `/home/fezzik/.opencode/plan/archive/notifications-plan.md`; the session
handoff is `docs/agents/archive/notifications/handoff.md`. It closed `next.md` §1's channel
question: the channel is the **in-app inbox** (P0–P3). **P4 (external delivery) was closed out
unbuilt** on 6 Dec 2026 — it remains a separate design pass, sketched in the archived plan §6 and
recorded in `next.md` §1. P0 (schema `009_notifications.sql` + the `src/lib/notifications/` bus,
`publishNotification()`), P1 (the `job_auto_approved` producer in `markLostJobs()`), P2
(`GET`/`POST /api/notifications`, the `NotificationsBell` in `NavBar`, and the `/notifications`
page), and P3 (the tick-end `auto_approval_digest`) all ship. The branch adds 70 tests (975
across 80 files, green in `America/Los_Angeles` and `Asia/Tokyo`; build clean apart from the three
known warnings). Retention is deferred in `gaps.md`; the open follow-ups from the merge review are
in `next.md`.

**Seasons & awards P0–P5 is complete, final-reviewed and merged to `main`** at `defacc2`
(7 Dec 2026); `production` is untouched. It ships the
awards schema (`010`–`012`), season window math, the tick close/roll with a frozen
`award_results` snapshot, participation/podium/Unicorn awards, leader-appreciation and Unicorn
coupons, the `season_closed`/`coupon_awarded` notifications, `/seasons` live standings and history,
the animated `/seasons/[id]/ceremony` podium, printable server-rendered certificates, the coupon
wallet with holder-redeem/leader-void, and the four awards controls in household settings. The
handoff is `docs/agents/archive/seasons-awards/handoff.md`; the plan and the superseded stub are
archived at `/home/fezzik/.opencode/plan/archive/`.

Four demo-session fixes rode along in the last commits: `POST /api/auth/signout` now actually clears
`dev-session` (the old `headers.append` clear was dropped when mixed with `response.cookies.set`),
the job page can no longer sit on a spinner (`jobLoadState.ts` + a 15s timeout), the mark-read POST
caps its `ids` array, and an approver who did the work gets **Withdraw**, not Send Back — §6 refuses
*every* decision from the assignee. The suite is capped at 4 workers (`vitest.config.ts`).

The points-economy plan is at `/home/fezzik/.opencode/plan/points-economy-plan.md`; it is **not yet
archived**. The earlier completed design/handoff documents are under `docs/agents/archive/` (with
their plan files at `/home/fezzik/.opencode/plan/archive/`); nothing there is live guidance. The
live documents are:

- What is unverified or deferred: `docs/agents/gaps.md`.
- What to do next: `docs/agents/next.md`.

## Test suite

**1361 tests across 139 files on `main` at `32ec1c0` (1339/134 at `e32ab26`, 1267/120 at `uat/readiness`, 1254/116 at `3293ed3`).**
Green in `America/Los_Angeles` on `32ec1c0` (and in both `America/Los_Angeles` and `Asia/Tokyo` on
`e32ab26` / PR #23 `e76653d`; `Asia/Tokyo` on PR #24 `d4f1962`). `npm run build` is clean with `0`
warnings (PR #23 split Node-only instrumentation into `src/instrumentation.node.ts`, eliminating the
three Turbopack edge warnings). The suite runs capped at **4 workers** (`vitest.config.ts`, see
AGENTS.md).

Integration tests invoke the real route handlers; unit tests cover the pure logic (schedule,
rotation, scoring, transitions, streaks, the day boundary, backlog split, season windows/standings,
certificate rendering); component render tests live in `src/__tests__/ui/` and opt in per file with
`// @vitest-environment happy-dom` + Testing Library (the global environment stays `node`). The
**17 component render test files** cover Front Door, Playboard, Command Mode, kiosk PIN
pad/profiles/idle guard, notifications, board scope, takeover requests, UAT walkthrough defects,
and IME-safe `MemberBoostInput`.

Coverage runs via `npx vitest run --coverage` (`@vitest/coverage-v8`; text/html report in
`coverage/`, gitignored). Latest baseline: **77.96% statements, 70.92% branches, 81.17% functions,
81.71% lines**.

## How chore generation works, in one screen

| Piece | Where | What it does |
|---|---|---|
| Day boundary | `src/lib/schedule.ts` | `todayIn`, `localDateOf`, `startOfLocalDay`, `calendarDateOf` — the only source of "which day is it" |
| Converge | `src/lib/slateAutoGen.ts` → `generateForSlateDay()` | Creates a slate's list for one day and its jobs, closes the list it supersedes, **never tops up an existing list** (D21) |
| Rotation | `src/lib/rotation.ts` | Occurrence-anchored: `floor(priorLists / holdsFor) % cast`; the count comes from `countListsBefore()` |
| Tick | `src/lib/tick.ts` → `runTick(now)` | Plans one `run_units` row per household per local day, claims with `FOR UPDATE SKIP LOCKED` + a 10-minute lease (3 attempts), runs `runHouseholdDay()` per unit, records on `scheduler_runs` |
| Retirement | `src/lib/retirement.ts` → `markLostJobs()` | `lost` for superseded / inactive-slate / stale one-off work; auto-approves `under_review` through `completeJob()` |
| Reconcile | `src/lib/reconcile.ts` → `reconcileSlateToday()` | On any slate/rotation edit, converges **today's** list in the same request; the one intended top-up |
| Backlog / scope | `src/lib/backlog.ts`, `src/lib/boardScope.ts` | Past-due open work split server-side; `restricted_board_scope` widens reads, never writes |
| Status colours | `src/lib/statusColor.ts` | The only place a status becomes a colour (D12) |

Triggers: `src/instrumentation.ts` (startup + every 15 minutes, behind `SCHEDULER_ENABLED=1`),
`POST /api/internal/tick` (shared secret), `POST /api/schedules/tick` ("Generate now", leader), and
any slate/rotation edit (reconcile).

## Points economy, in one screen

| Piece | Where | What it does |
|---|---|---|
| Ledger + award helper | `src/lib/points/award.ts` → `awardPoints()` | The only ledger writer; inserts the row and updates `points_total` in one transaction (caller or its own) |
| Scoring | `src/lib/points/score.ts` | `resolveJobPoints` (base + adjustment + boost), assignment/verification fees, loss and un-completion penalties |
| Settings | `src/lib/points/settings.ts` | Stored switches/rates + the effective read that folds `leaderboard_enabled` off while points are off; `ensureHouseholdPointsSettings` |
| Completion | `src/lib/jobCompletion.ts` → `completeJob()` | The single "done" writer; pays work + the completion assignment fee through the helper (verification fees stay review-only) |
| Loss | `src/lib/jobLoss.ts` → `resolveLostJob()` | The single loss writer; loss assignment fee and penalty per reason |
| Review | `src/lib/review.ts` → `applyReview()` | Decides a completion; the verification fee is paid only through `PUT /api/reviews` (`viaReviewEndpoint`) |
| Un-completion | `src/lib/jobUncompletion.ts` → `uncompleteJob()` | `done` → `doing` in the next cycle, reversals, optional penalties, MRU update |
| Amnesty / forgiveness | `src/lib/points/forgiveness.ts`, `src/lib/points/coverage.ts` | `forgivePoints()`; coverage allocates against debits oldest first, never mints, can never refund twice |
| Settings / points-off | `src/app/api/household/[householdId]/points-settings/route.ts` | Leader-only; points-off needs an explicit confirmation and deletes the household ledger, links and totals in one transaction |
| Transaction links | `db/migrations/008_points_ledger_links.sql` | `previous_transaction_id` for a single backref; `points_ledger_links` for amnesty/forgiveness covering several debits |

## Seasons & awards, in one screen

| Piece | Where | What it does |
|---|---|---|
| Window math | `src/lib/awards/seasons.ts` | `seasonWindow(startKey, lengthWeeks, tz)`; pure, local-day ends, no calendar anchoring (S2) |
| Open/close | `src/lib/awards/close.ts` | `ensureOpenSeason`/`ensureSeasonRoll`/`closeSeason`: the single writer of `award_periods`/`award_results`/`coupons`; one `withTx`, frozen snapshot, S3 rank, podium/participation/Unicorn, coupons (S5/S6/S7/S9) |
| Assignment events | `db/migrations/012_assignment_events.sql` | A `jobs` trigger records each human assignment action; leader-appreciation coupons count these, independent of fee settings |
| Notifications | `src/lib/awards/notify.ts` | `season_closed` + `coupon_awarded`, published after the close transaction commits (S12), dedupe `season-closed-<periodId>` / `coupon-<couponId>` |
| Reads | `src/lib/awards/standings.ts` | Live ledger standings for the open season; frozen history/ceremony from `award_results` only |
| Pages | `/seasons`, `/seasons/[id]/ceremony` | Live standings + past seasons; replayable podium, Unicorn card, participation list; gated on `showCompetitive` **and** `awardsEnabled` |
| Certificate | `/seasons/[id]/certificate/[userId]` | Server-rendered printable HTML from the frozen snapshot; period net headline, running balance secondary |
| Coupons | `/api/coupons`, `/api/coupons/[id]/redeem` | Wallet read (self, or leader for a member) and one audited write: holder redeems, leader voids; `used_by` records the actor |
| Settings | `PointsSettingsSection` | Awards/Unicorn/coupons switches + season length in weeks (leader-only) |

## Recent history worth keeping

- **PR #22–#26 (`593af2c` → `32ec1c0`)** merged to `main` (28–29 Dec 2026 UTC): docs/`test:fast`
  script (PR #22), live UAT walkthrough defect fixes + `instrumentation.node.ts` split eliminating
  all 3 Turbopack edge warnings (PR #23), QR tablet pairing + `KanbanBoard` transition guards + HTTP
  LAN copy fallback (PR #24), modern web guidance cleanup for IME/timeout/immutable sorts (PR #25),
  and enlarged picker emoji PIN keys (PR #26). Suite at **1361 tests / 139 files**; see the header.
- **UI/UX design pass (PR #21, `e32ab26`) & kiosk PIN pad UX (PR #20, `51a9c86`)** merged to `main`
  (28 Dec 2026 UTC): split Playboard/Command/Front Door design pass P0–P5 + walkthrough polish
  (AA tokens, household themes, shared UI primitives, responsive shell, `/dashboard` D12 progress
  bar, 5-tab `/household` hub, Command authoring, legacy route redirects, `/swap-meet` stub) plus
  the 10-emoji phone `PinKeypad`, louder picker auth notice, and updated `IdleGuard` copy
  (1339 tests / 134 files; see the header).
- **UAT test hardening** merged to `main` at `3293ed3` (22 Dec 2026): websudo cookie parsing fix
  (last-dot split, payload/hash validation, awaited DB lookup), auth-profile / household-admin /
  member-PIN / websudo integration tests, the first three component render tests and the
  happy-dom + Testing Library setup, `.test.{ts,tsx}` discovery, `AUTH_MODE=dev` pinning, and
  `@vitest/coverage-v8` with the first coverage baseline (1254 tests / 116 files; see the header).
- **Observability P0–P6** merged to `main` at `ae7bf8e` (8 Dec 2026); branch gate count 1213/109.
- **Seasons & awards P0–P5** is complete, final-reviewed and merged to `main` at `defacc2`:
  P0 schema/settings/window, P1 close/rank/awards/coupons + tick roll, P2 notifications, P3
  standings/ceremony, P4 certificates/wallet/redemption, P5 demo-season seed + settings UI + docs.
  The final review found one cross-phase seam — a member removed after close dropped from the
  ceremony and dead-linked their certificate — fixed with a regression. The plan and stub are
  archived under `/home/fezzik/.opencode/plan/archive/`; the handoff is
  `docs/agents/archive/seasons-awards/handoff.md`.
- **Points economy P0–P5** is complete, reviewed and merged to `main` at `95deff9`:
  P0 safety, P1 schema/scoring/settings/ledger, P2 completion/loss/fees/penalties/
  negative/amnesty/forgiveness, P3 un-completion cycles, P4 UI/settings/points-off, P5
  links/docs/seed. The plan is `/home/fezzik/.opencode/plan/points-economy-plan.md` (not archived).
- **Ownership/reviews P0–P5** are complete and merged to `main` at `b76c75e` (P0 schema + single
  writer, P1 completions, P2 takeovers, P3 owner release, P4 expiry + retirement freeze, P5
  queue/docs/seed); `production` untouched. The remaining seams are in `docs/agents/next.md` §4.
  The session handoff is archived at `docs/agents/archive/ownership-reviews/handoff.md`.
- **Generation P0–P8** merged to `main` (P0–P5 at `8c62cde`, P6–P8 after it). Its phase branches
  have been deleted; the per-phase map is archived at
  `docs/agents/archive/generation/history.md`.
- **Notifications P0–P3 + demo-session fixes** merged to `main` at `5035c0f` (see the header). The
  merge review found the first draft of the review-button fix was inert — it offered Send Back to an
  approver who did the work, which §6 refuses for *every* decision from the assignee. Withdraw is
  the correct lever. That is the second time a green suite passed a fix that the server would have
  rejected.
- Three review passes over P3–P7 found bugs that had already passed their own green suites —
  most had a regression test added. That is why every phase gets reviewed before the next starts.

## `production`

`origin/production` is at `813cde1` (`Merge pull request #12 from johngarciasre/main`, right after
UAT readiness / RLS hardening `6ba2823`; no local `production` branch). It is a read-only mirror:
**never write to it**, local or remote. Promotion is a human action on GitHub.
