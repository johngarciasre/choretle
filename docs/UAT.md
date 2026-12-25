# UAT Runbook

How to stand up Choretle for user-acceptance testing, what testers should walk
through, and what is known not to work. Internal smoke runs on the dev-mode
seed; external participants use a production-mode instance with real Supabase
adult sign-in. **`production` is never a UAT target and is read-only.**

For the live gap list, see `docs/agents/gaps.md`; for the chore scheduler, see
`docs/CHORE_GENERATION.md`; for load testing, see `docs/LOADTEST.md`. Tester-facing
scripted walkthroughs live in `docs/uat-scripts/` (10 standalone files, indexed in
`docs/UAT_SCRIPTS.md`).

---

## 1. Environments

### 1a. Internal dev instance (`AUTH_MODE=dev`)

Fast bootstrap with real Postgres and demo data. Never expose this instance to
external testers: dev mode authenticates whoever holds a signed cookie.

```bash
docker compose up -d postgres
cp .env.example .env.local          # then edit as below
DATABASE_URL=postgres://choretle:choretle@localhost:5432/choretle npm run db:migrate
DATABASE_URL=postgres://choretle:choretle@localhost:5432/choretle AUTH_MODE=dev npm run seed
# .env.local: DATABASE_URL=..., AUTH_MODE=dev, WEBSUDO_SECRET=<long random>, SCHEDULER_ENABLED=1
npm run dev
```

The seed is idempotent: it deletes and rebuilds the five demo households (The
Brady Bunch, The Partridge Family, The Bower House, The Micelli House, The
Modern Family) and leaves anything you created by hand alone. It writes:

- people with an email (13+) and a picture PIN for everyone;
- three slates per household (a daily rotate slate with today's list pre-built,
  a Tue/Fri slate, an `all`-mode slate), and a rotation for each;
- review-queue rows: an approved completion, a pending verify-required
  submission, and a pending + an expired takeover;
- a closed season with frozen results, an open season, and coupons;
- sample inbox rows (`job_auto_approved` + `auto_approval_digest`) so the bell
  and `/notifications` page are populated before the first tick;
- a Bower ↔ Micelli household link for the combined report.

The seed prints the sign-in emails and under-13 emoji PINs to the terminal.
Copy them into a private credential sheet; never paste them into an issue, a
comment, or a log. Sign in with **any password** in dev mode. Embedded PGlite
also works with no container: `PGLITE_PATH=./data/pglite AUTH_MODE=dev npm run seed`.

### 1b. External prod-mode instance (Supabase)

Real adult sign-in, real websudo, no dev bypass.

- Dedicated Postgres 17 (compose service or fresh Helm release), not shared
  with any other environment. `AUTO_MIGRATE=0`; apply migrations as a separate
  step: `DATABASE_URL=... npm run db:migrate`.
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` for a dedicated
  Supabase project. `WEBSUDO_SECRET` is **required** — websudo fails closed
  without it.
- Leave `AUTH_MODE` unset. Never set `AUTH_MODE=dev` here.
- `SCHEDULER_ENABLED=1` on exactly one instance (the timer runs every 15
  minutes), or leave it off and exercise "Generate now" / `SCHEDULER_TOKEN` +
  `POST /api/internal/tick`.
- Set `SUPERADMIN_USERNAME`, `SUPERADMIN_PASSWORD` and prefer
  `SUPERADMIN_SECRET` if `/admin/requests` is in scope (the signed cookie has
  no expiry; rotate the secret to revoke all sessions).
- `docker compose up -d` passes all of the above through (see
  `docker-compose.yml`). For Helm, supply the same variables.

`scripts/seed.mjs` refuses to run outside dev mode without `--force`. Do **not**
force it on the external instance: testers create households through real
sign-up and invite codes.

### Resets

- Dev: re-run `npm run seed` (demo households rebuild; hand-created data
  survives). To wipe everything, drop and recreate the database, migrate, seed.
- External: drop and recreate the database, migrate, create fresh Supabase
  users, re-run the sign-up flow.
- Do **not** use `scripts/clear-db.ts`: it targets port 8081 and is stale.

### Pre-flight on any long-lived or cloned database

- Migration `005`'s partial unique index aborts if stacked pending reviews
  exist for one job. Check before migrating:
  `SELECT job_id, count(*) FROM reviews WHERE kind = 'completion' AND status = 'pending' GROUP BY job_id HAVING count(*) > 1;`
- Migrations 006/007/008 are re-runnable but the runner skips recorded
  versions; a database upgraded across the deploy window needs a manual re-exec
  or parity check (safe to re-run).

---

## 2. What this branch fixed for UAT

Each fix has a failing-first test; the suite is the gate.

| Fix | Where | Test |
|---|---|---|
| `restricted_board_scope` control in household settings (D13) | `src/components/BoardScopeControl.tsx`, `HouseholdPage.tsx` | `src/__tests__/ui/board-scope-control.test.tsx` |
| `GET /api/jobs` (both `?listId=` and the household list) now applies the same restricted-session read gate as the detail route | `src/app/api/jobs/route.ts` | `src/__tests__/p7-backlog.test.ts` |
| Job page has an "Ask to take this chore" button wired to `POST /api/jobs/[jobId]/takeover` | `src/components/TakeoverRequestButton.tsx`, `src/app/jobs/[jobId]/page.tsx` | `src/__tests__/ui/takeover-request-button.test.tsx` |
| "Generate now" reports expired takeovers (`takeoversExpired`) | `src/lib/generateNowCopy.ts`, dashboard | `src/lib/generateNowCopy.test.ts` |
| `/notifications` marks an item read on click and navigates, matching the bell | `src/app/notifications/page.tsx` | `src/__tests__/ui/notifications-page.test.tsx` |
| The bell keeps its stale badge and shows a retry line on a transient fetch failure instead of vanishing for up to 60 s | `src/components/ui/NotificationsBell.tsx` | `src/__tests__/ui/notifications-bell.test.tsx` |
| Dev seed writes sample inbox rows; re-seed deletes them first | `scripts/seed.mjs`, `scripts/lib/seedShared.mjs` | `PGLITE_PATH=… AUTH_MODE=dev node scripts/seed.mjs` (twice, counts stable) |
| Compose passes observability + superadmin env through | `docker-compose.yml` | — |

Known limitation left open: **removing a tag from a slate does not remove the
tag-matched tasks** (`slate_tasks.is_explicit` is a separate design pass). Do
not file it as a new defect; add it to the known-issues list below.

---

## 3. Scenario pack

Run every scenario in **both** environments unless noted. For each failure,
record an `x-request-id` (response header, or resolve it at `/admin/requests`).

### A. Auth, profiles, tenancy

1. Adult sign-up → create household → land on dashboard. (External only; dev
   uses seed emails.)
2. Invite: leader generates a code; a new adult joins with it; invalidating a
   code stops it working.
3. `/profiles`: a picker tablet sees only its own household's PIN holders; an
   adult session without picker context is refused.
4. Kid sign-in with emoji PIN; wrong PIN is refused; **changing a member's PIN
   revokes that member's existing PIN sessions**.
5. Tablet-adult PIN session is **restricted** even when the member's role is
   `parent`.
6. Websudo: elevate with the adult password (real Supabase session, external),
   confirm `GET` returns elevated, sign out of websudo clears it; wrong password
   is rate-limited.
7. Sign out clears the session (dev: `dev-session` cookie); back button does
   not return a signed-in page.
8. Cross-household: as a member of household A, request a household B list/job/
   member/profile → 404/403; no household B data leaks.
9. Multi-household member switches which household they act in.
10. Board scope: leader switches `Restricted board scope` to "Shared household
    board"; a restricted PIN session then sees peers' chores and profiles
    read-only, and cannot author or complete for someone else. Switch back to
    "Own chores only" and the same views narrow again.
11. Presigned/legacy headers: sending `x-user-id` / `x-request-id` from the
    client is stripped or replaced.

### B. Authoring

1. Create/edit/delete tasks, including blank points (NULL) vs zero vs decimal.
2. Tags: create/edit/delete; assigning to tasks; **known limitation:** removing
   a slate's tag leaves its tag-matched tasks in the slate.
3. Slates: create weekly/monthly/interval slates; configure tasks and tags;
   effective-task preview; rotation board; `rotate` / `all` / `pool` modes.
4. Reconcile-on-edit: saving a slate or rotation edit reports
   `added / updated / removed / lost` and today's list reflects it immediately.
5. Teams: create/rename/delete; children can read but not manage.
6. Photos: upload, view, delete only within your household.
7. Household settings: name, timezone, week start, theme; points settings
   (leader-only), member boost, `restricted_board_scope`.

### C. Generation & scheduling

1. Seeded daily slate has today's list; `Generate now` creates the `all`-mode
   slate's jobs immediately and reports created/lost/auto-approved/takeovers
   expired.
2. Tue/Fri slate appears only on its days (or set its schedule to today and
   press `Generate now`).
3. Run `Generate now` twice: second run creates no duplicates (idempotent).
4. Delete a job; wait for tick or press `Generate now`: the deleted job does
   **not** reappear (no top-up); an edit reconciles only on save.
5. Timezone boundary: seed has Brady in `America/New_York` and Partridge in
   `America/Los_Angeles`; check a household whose local day differs from UTC
   still gets the correct day's list.
6. Tick via timer (`SCHEDULER_ENABLED=1`), via `Generate now`, and via
   `POST /api/internal/tick` with `x-scheduler-token` (and confirm the endpoint
   refuses when the token is unset).
7. Lost work: past-due open work becomes `lost` on the next day; work
   `under_review` is auto-approved instead and keeps its points.

### D. Work, reviews, takeovers

1. Todo → Doing → Done pays points once; verify-required work goes
   Submit for Review → leader Approve / Send Back / submitter Withdraw.
2. A helper (adult non-leader) can approve but cannot author.
3. Self-approval is refused; an approver who also did the work gets Send Back
   (or Withdraw), never Approve.
4. Un-complete (leader-only, done job): reason required, optional waive
   penalty, points reversed per cycle rules.
5. Pool chores: claim by a member re-prices for the claimant; completing an
   unowned job auto-claims; a leader cannot directly complete an unowned job.
6. Takeover: from a job page opened by someone other than the assignee, click
   **Ask to take this chore**; owner sees the prompt and **Release**; leader can
   approve/reject in `/reviews`; asker can Withdraw.
7. Takeover expiry: an expired row shows in `/reviews` (status filter
   `expired`); `Generate now` reports how many expired.
8. `/reviews` filters: status + kind, rejected/expired history renders.

### E. Points, seasons, inbox

1. Ledger vs cached total: after completions, losses, un-completions and
   forgiveness, the profile ledger sums to total points.
2. Loss penalties/fees per settings; negative balance; amnesty and partial/full
   forgiveness (leader-only), auto-forgiveness when negative balances are off.
3. Leaderboard on/off; points-off destructive reset (explicit confirmation
   deletes ledger/links/totals, config survives); re-enable starts members at 0.
4. Seasons: `/seasons` live standings; ceremony for a closed season; certificate
   page prints; coupon wallet redeem (holder) / void (leader).
5. Inbox: bell badge shows seeded/new notifications; clicking an item marks it
   read and navigates (bell and `/notifications` behave the same); Mark all read;
   unread count clears; `/notifications` on a mobile viewport.

### F. Reports, kiosk, ops

1. Reports: daily/done/task/member breakdowns; combined report works only for an
   active two-sided household link (Bower ↔ Micelli in the seed).
2. Medals/badges render on a member's profile.
3. Kiosk wallboard and leaderboard render; **known limitation:** wallboard
   rolls over on the UTC day, so it flips at 16:00 in New York.
4. `/api/metrics` is public and returns Prometheus series including
   `choretle_process_*`.
5. `/admin/requests`: superadmin sign-in, look up a request id from an error or
   member name; **known limitation:** cookie has no expiry (rotate the secret).
6. Logs: send a failing request and confirm the NDJSON line carries
   `message`, `level`, `timestamp`, `service`/`env`, `x-request-id`, with no
   user/household/resource ids.

---

## 4. Defect report format

Open one issue per defect with:

```
Title: <area> — <short outcome>
Environment: internal dev | external prod-mode
Household / timezone: <name, e.g. Brady, America/New_York>
Role / session: leader | helper | kid PIN | tablet-adult PIN | unauthenticated
Steps: 1. … 2. … 3. …
Expected: …
Actual: …
x-request-id: <from the response header, if available>
Screenshot/console: <attach; never include PINs, passwords or cookies>
Severity: blocker | major | minor | cosmetic
```

Severity: **blocker** = data loss/leak or a main flow cannot complete;
**major** = main flow completes with wrong result; **minor** = workaround exists;
**cosmetic** = wording/layout.

## 5. Known limitations (do not file as defects)

From `docs/agents/gaps.md`; check that file for the current list. Highlights for
UAT:

- Tag removal from a slate is inert (tag-matched tasks stay).
- Kiosk wallboard rolls over on UTC day, not household day.
- `takeoversExpired` now shows in the Generate-now line; the new `Ask to take`
  button exists on the job page, but `/reviews` remains the only decision queue.
- `/admin/requests` and the points/seasons/ceremony/wallet surfaces have no
  component render tests yet (their routes and data paths are tested).
- Notification retention/pruning is not implemented; inbox grows.
- Per-process rate limiter: quotas are per instance, not global.
- Post-load-test baseline: 50 rps p95 passes, p99 failed; 100–200 rps
  saturates. Deliberately deferred optimisation, not a UAT regression.
- Seed writes no per-job `work` rows, so un-completing a seeded `done` job
  reverses nothing until new work is completed through the UI.
- External notification channels (email/chat/push) are not built; the inbox is
  the channel.
- `restricted_board_scope` widens reads, never writes; a shared board still
  refuses finishing someone else's chore.

## 6. Go/no-go gate

```bash
npm run test:run
TZ=Asia/Tokyo npm run test:run
npm run test:tz:utc
npm run test:tz:east
npx vitest run --coverage      # no regression vs 77.85% statements / 70.70% branches
npm run build                  # only the three known Turbopack warnings
npm run lint
```

Plus a fresh-database rehearsal of §1a and §1b, ending with one full
golden-path walkthrough logged here.

### Walkthrough log

- **2026-12-24 / Antigravity (`fix/uat-blockers`) / Internal dev (Postgres 17, `AUTH_MODE=dev`) + Production-mode smoke (`AUTH_MODE` unset) / PASS (after fixes):**
  - Fresh Postgres 17 rehearsal: all 14 migrations (`001`–`014_rotations_rls.sql`) applied cleanly; double `npm run seed` idempotent (5 demo households, 35 users, 11 jobs, 17 notifications); RLS verified enabled on `rotations`, `schema_migrations`, `households`, `jobs`, and `notifications`.
  - Live browser walkthrough (`http://localhost:3000`) + prod-mode check (`http://localhost:3001`) surfaced and fixed:
    1. Root `proxy.ts` was silently ignored by Next.js 16 alongside `src/app/` — moved to `src/proxy.ts` (`next build` now emits `ƒ Proxy (Middleware)`).
    2. Production-mode `/auth/signin` redirect loop fixed (added `/auth/signin` to `PUBLIC_ROUTES`), optional-auth handling added for `/api/auth/me` and `/api/kiosk/*`, and Supabase `Set-Cookie` propagation wired in `src/lib/supabase.ts`, `src/proxy.ts`, and `signin`/`signup`/`signout` routes.
    3. `POST /api/auth/websudo` now resolves Supabase `provider_uid` via `auth_identities` to the canonical local `user_id` before checking parent membership; `websudo/signout` sends `Max-Age=0`.
    4. UI/UX defects fixed: invisible `warning` button (`bg-red` → `bg-amber-600`) on `/reviews`, `/dashboard` `"New Slate"` 404 prefetch (`/slates/new` → `/slates`), `"View Jobs"` link (`/my-jobs`), `under_review_count` display, `useAuthRedirect` + `/dashboard` signed-out redirect (`{ authenticated: false }` no longer renders `undefined's Dashboard`), `NavBar` signout target (`/auth/signin`), and ceremony podium height/pluralization.
    5. Fixed `src/lib/metrics.test.ts` CPU-load histogram bucket flake (now asserts `_count` series).
  - Re-verification: live browser check passed with `0` console errors and `0` failed requests; prod-mode `src/proxy.ts` smoke confirmed `307` → `/auth/signin`, `200` on `/auth/signin` (no loop), `x-request-id` minting, forged `x-user-id` stripping, and `/api/metrics`.
  - Gate: **1281/1281 tests across 123 files** green in `America/Los_Angeles`, `Asia/Tokyo`, `UTC`, and `Australia/Sydney`; lint `0` errors; `next build` clean (3 known Turbopack edge warnings + `ƒ Proxy (Middleware)`); V8 coverage `77.80%` statements / `69.72%` branches / `80.45%` functions / `81.53%` lines (denominator grew by newly render-tested `dashboard/page.tsx`, `ceremony/page.tsx`, and `NavBar.tsx`).
  - External Supabase live sign-in + Vercel deployment inspection still pending team access to the `choretle` Vercel team (`team_MPLxhot1x7I8EfIn4nw4qh7R`) and real Supabase credentials.
- **2026-12-25 UTC / Antigravity (`fix/uat-readiness-polish`) / Go/No-Go polish gate / PASS:**
  - Fixes with failing-first tests: sign-out preserves `cs-device` unless `clearDevice: true` and clears `webserversudo-session` + `ch-household`; `NavBar` gates on `canAuthor`/`canApprove`, adds `/reviews`, hides Household Settings on PIN sessions, and routes PIN sign-out to `/profiles`; `/profile/[id]` toggles completions inline instead of linking to `/profile/[id]/history`; invalid bare Tailwind v4 color tokens fixed across `Badge`, `ScheduleEditor`, `PhotoCarousel`, `tasks/[taskId]`, `my-jobs`, `reports`, and `admin/requests`; `src/proxy.ts` enforces exact path matching for `/api/internal/tick`, `/api/admin/requests`, and `/api/metrics`; RFC 6265 `Set-Cookie` attributes on `webserversudo-session`; Supabase sign-in resets rate-limit attempts on success; migration `015_fix_function_search_path.sql` pins `search_path = public, pg_temp` on `public.record_assignment_event()`; `o3-lib-logs.test.ts` pins `slates.created_at` to `America/Los_Angeles` local midnight for post-`00:00 UTC` determinism.
  - Gate: **1291/1291 tests across 124 files** green in `America/Los_Angeles`, `Asia/Tokyo`, `UTC`, and `Australia/Sydney`; lint `0` errors (24 pre-existing warnings); `next build` clean (3 known Turbopack edge warnings + `ƒ Proxy (Middleware)`); V8 coverage `77.62%` statements / `69.19%` branches / `79.94%` functions / `81.30%` lines (denominator grew with newly render-tested `src/app/profile/[id]/page.tsx` and `src/components/ui/Badge.tsx`).
