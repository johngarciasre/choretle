# Observability vocabulary (P0 freeze)

The single vocabulary shared by logs, Prometheus route labels (P3) and
OpenTelemetry spans (P4). **Frozen in P0.** Change it only with a new decision;
do not let a route sweep invent a second naming scheme.

## Route label table (`withRoute` labels)

Every request-path handler under `src/app/**/route.ts` — 73 files
(72 API + 1 certificate) — and every exported method. The
label is exactly `METHOD /path/[segment]`. This is the same string Next emits as
`next.route`, so P3's route labels and P4's traces share one vocabulary.

Derived mechanically from the files and their exports; **125 entries**
(124 under `/api`, 1 certificate). The derivation:

- path = the file's directory relative to `src/app`, with `route` stripped;
- route groups `(group)` removed (none exist today);
- dynamic segment names preserved **verbatim** (`[slateId]`, `[userId]`,
  `[file]`, …) — `normalizeAppPath` does not rename them;
- no catch-all segments exist.

**P2/A3 addition:** `GET /api/admin/requests` is the one entry added after the
P0 freeze (amendment A3). **P3 addition:** `GET /api/metrics` joins it (O6, and
the P3a amendment A5 correction leaves tick metrics inside `runTick`). Every
other row is unchanged.

Cross-checked against `src/__tests__/api-inventory.ts` (`routeTable()`), which
walks the same files and parses the same export aliases.

> The table is derived from the tree: 72 `route.ts` files export 124 methods,
> including `/api/internal/tick`'s bare `POST` and `/api/admin/requests`'s bare
> `GET`. Cross-checked against `src/__tests__/api-inventory.ts` (`routeTable()`).

Next's behaviour, cited:

- `node_modules/next/dist/shared/lib/router/utils/app-paths.js` —
  `normalizeAppPath()`: drops empty and group segments, drops a trailing
  `page`/`route`, keeps every other segment literal.
- `node_modules/next/dist/server/normalizers/built/app/app-pathname-normalizer.js`
  — applies `normalizeAppPath` "with the trailing `/page` and other route group
  information stripped".
- `node_modules/next/dist/docs/01-app/02-guides/open-telemetry.md` — `next.route`
  is "the route pattern of the request" and appears on `[http.method]
  [next.route]`, `render route (app) [next.route]` and `executing api route
  (app) [next.route]` spans.

| Label |
| --- |
| `GET /api/admin/requests` |
| `POST /api/auth/enroll` |
| `POST /api/auth/enroll/consume` |
| `POST /api/auth/enroll/pair` |
| `POST /api/auth/enroll/pair/approve` |
| `DELETE /api/auth/household` |
| `POST /api/auth/household` |
| `POST /api/auth/kid` |
| `GET /api/auth/me` |
| `GET /api/auth/profiles` |
| `GET /api/auth/signin` |
| `POST /api/auth/signin` |
| `GET /api/auth/signout` |
| `POST /api/auth/signout` |
| `GET /api/auth/signup` |
| `POST /api/auth/signup` |
| `GET /api/auth/superadmin` |
| `POST /api/auth/superadmin` |
| `POST /api/auth/superadmin/signout` |
| `POST /api/auth/touch` |
| `GET /api/auth/websudo` |
| `POST /api/auth/websudo` |
| `POST /api/auth/websudo/signout` |
| `GET /api/avatars/[file]` |
| `GET /api/coupons` |
| `POST /api/coupons/[id]/redeem` |
| `GET /api/dashboard` |
| `GET /api/household` |
| `POST /api/household` |
| `DELETE /api/household/[householdId]` |
| `GET /api/household/[householdId]` |
| `PUT /api/household/[householdId]` |
| `GET /api/household/[householdId]/points-settings` |
| `PUT /api/household/[householdId]/points-settings` |
| `GET /api/household/[householdId]/teams` |
| `POST /api/household/[householdId]/teams` |
| `DELETE /api/household/[householdId]/teams/[teamId]/members` |
| `GET /api/household/[householdId]/teams/[teamId]/members` |
| `POST /api/household/[householdId]/teams/[teamId]/members` |
| `GET /api/household/devices` |
| `DELETE /api/household/devices/[deviceId]` |
| `GET /api/household/join` |
| `POST /api/household/join` |
| `DELETE /api/household/join/[code]` |
| `POST /api/household/join/generate-code` |
| `GET /api/household/links` |
| `POST /api/household/links` |
| `DELETE /api/household/links/[linkId]` |
| `POST /api/household/links/[linkId]` |
| `POST /api/household/members` |
| `PUT /api/household/members/[userId]/boost` |
| `POST /api/household/members/[userId]/pin` |
| `GET /api/household/swap-meet` |
| `POST /api/internal/tick` |
| `DELETE /api/jobs` |
| `GET /api/jobs` |
| `POST /api/jobs` |
| `PUT /api/jobs` |
| `GET /api/jobs/[jobId]` |
| `POST /api/jobs/[jobId]` |
| `PUT /api/jobs/[jobId]` |
| `POST /api/jobs/[jobId]/takeover` |
| `POST /api/jobs/[jobId]/uncomplete` |
| `GET /api/jobs/kanban` |
| `GET /api/kiosk/leaderboard` |
| `GET /api/kiosk/wallboard` |
| `GET /api/medals` |
| `POST /api/members/[userId]/points/forgiveness` |
| `GET /api/metrics` |
| `GET /api/notifications` |
| `POST /api/notifications` |
| `GET /api/photos` |
| `POST /api/photos` |
| `DELETE /api/photos/[photoId]` |
| `GET /api/profile/[id]` |
| `PUT /api/profile/[id]` |
| `GET /api/reports` |
| `GET /api/reviews` |
| `DELETE /api/reviews/[reviewId]` |
| `GET /api/reviews/[reviewId]` |
| `PUT /api/reviews/[reviewId]` |
| `DELETE /api/rotations` |
| `GET /api/rotations` |
| `POST /api/rotations` |
| `PUT /api/rotations` |
| `DELETE /api/rotations/[rotationId]` |
| `POST /api/schedules/generate` |
| `POST /api/schedules/tick` |
| `GET /api/seasons` |
| `GET /api/seasons/[id]` |
| `GET /api/slates` |
| `POST /api/slates` |
| `DELETE /api/slates/[slateId]` |
| `GET /api/slates/[slateId]` |
| `PUT /api/slates/[slateId]` |
| `GET /api/slates/[slateId]/adjustments` |
| `PUT /api/slates/[slateId]/adjustments` |
| `GET /api/slates/[slateId]/tags` |
| `PUT /api/slates/[slateId]/tags` |
| `GET /api/slates/[slateId]/tasks` |
| `PUT /api/slates/[slateId]/tasks` |
| `GET /api/swap-meet` |
| `POST /api/swap-meet` |
| `DELETE /api/tags` |
| `GET /api/tags` |
| `POST /api/tags` |
| `PUT /api/tags` |
| `DELETE /api/tasks` |
| `GET /api/tasks` |
| `POST /api/tasks` |
| `PUT /api/tasks` |
| `DELETE /api/tasks/[taskId]` |
| `GET /api/tasks/[taskId]` |
| `PUT /api/tasks/[taskId]` |
| `DELETE /api/tasks/subtasks` |
| `GET /api/tasks/subtasks` |
| `POST /api/tasks/subtasks` |
| `PUT /api/tasks/subtasks` |
| `DELETE /api/tasks/subtasks/[subtaskId]` |
| `DELETE /api/teams` |
| `GET /api/teams` |
| `POST /api/teams` |
| `PUT /api/teams` |
| `DELETE /api/users` |
| `GET /api/users` |
| `PUT /api/users` |
| `GET /seasons/[id]/certificate/[userId]` |

### Route flags for P3

- Two bare exports are handler-is-the-authority and carry no `withTenant`:
  `POST /api/internal/tick` (shared scheduler token) and
  `GET /api/admin/requests` (signed superadmin cookie). Both must stay bare in
  P3; compose `withRoute` around them without wrapping a tenant.
- `/seasons/[id]/certificate/[userId]` has **no `/api` prefix**. Its label is
  `GET /seasons/[id]/certificate/[userId]`, not `/api/...`.
- Static siblings of `[householdId]` — `join`, `devices`, `links`,
  `members`, `swap-meet` — are literal segments and must not collapse into the
  dynamic `/api/household/[householdId]` label.
- `withRoute` does **not exist yet**; P3 creates it and applies this table.

## Span-name / attribute policy (T2)

`choretle.tick` wraps one tick run. Under it, one `choretle.household-day` child
span per claimed unit.

Allowed attributes **only**:

- outcome counts (`jobsCreated`, `jobsLost`, `jobsAutoDone`,
  `takeoversExpired`, …);
- `run_id` (the `scheduler_runs.id`);
- `unit_id` (the `run_units.id`);
- the local date (`localDate`, a `YYYY-MM-DD` day key).

Never as a span attribute: user ids, household ids, emails, names, PINs, join
codes, session tokens, SQL text/parameter values. **O3 applies to traces too.**
`HouseholdDay` and `UnitResult` carry `householdId`; that field must not be
attached to a span even though the in-process result needs it.

## Pinned tool versions (record only — not installed in P0)

| Tool | Pin | Phase |
| --- | --- | --- |
| `prom-client` | `15.1.3` | P3 |
| `@vercel/otel` | `2.3.0` | P4 |
| `@opentelemetry/api` | `1.10.0` | P4 |
| `@opentelemetry/instrumentation-pg` | `0.76.0` | P4 |
| k6 (docker image) | `2.4.0` | P5 |

No `package.json` change in P0.

## Audit result summary

Every server log call site was swept against O3. Fixed in P0 (each with a
regression test that fails without the fix):

| Site | Fix |
| --- | --- |
| `src/lib/reconcile.ts` `logInfo`/`logError` | dropped `slateId`/`householdId`; kept counts/err/stack |
| `src/lib/tick.ts` season-roll + unit-failure `logError` | dropped `householdId`; kept `localDate`, attempts, exhausted, reason |
| `src/lib/notifications/notify.ts` `logWarn` | message only; no `householdId` |
| `src/lib/slateAutoGen.ts` `logError` + thrown `GenerationError` | dropped `slateId` from payload and from the failure text |
| `src/lib/jobCompletion.ts` two `logError` | dropped `jobId` |
| `src/app/api/auth/signout/route.ts` `error` | safe shape `{ err: String(e), stack }` instead of the raw error |
| `src/app/api/auth/signin/route.ts` `error` | same safe shape (`dbError`) |
| `src/app/api/auth/signup/route.ts` two `error` | same safe shape (`dbError`) |
| `src/app/api/slates/route.ts` `error` | same safe shape |
| `src/app/api/slates/[slateId]/tasks/route.ts` `error` | same safe shape |
| `src/app/auth/signin/page.tsx` client log | logs `summarizeAuthResponse()` (status/role/hasHousehold/hasError), never the auth body with email/userId/householdId |

Why the error-object fixes matter (O3.2): a pg `unique_violation` carries
`detail` = `Key (id)=(<uuid>) already exists`, plus `hint`/`where`. The safe
shape keeps only `String(err)` + `stack`, which cannot carry those fields.

**Out-of-scope note:** `scripts/**` operator output was left alone. The seeder
prints generated name/PIN/email pairs and `simulate-week.ts`/`clear-db.ts` print
ids, but these are operator tools, not request-path logs. O3's P1 console sweep
names only `instrumentation.ts` and `src/db/index.ts`.
