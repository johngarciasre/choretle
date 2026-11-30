# Choretle - Project Status (Updated Aug 26, 2026)

## CRITICAL RULES
- **NEVER** push to `production` branch without explicit user permission
- **NEVER** use `--force` or `-f` flag on any git push — ever. This can destroy commits.
- Always check which branches exist and what's ahead/behind before pushing anywhere except `main`.

## Objective
Choretle is a multi-household SaaS: Postgres is the only data layer, the household is the tenant, and children sign in with a PIN rather than an email.

## Important Details
- Next.js 16.3.1 with App Router, Turbopack (default), TypeScript, Tailwind CSS, Drizzle ORM, and Vitest.
- Database strategy: Postgres (`pg`) configured by `DATABASE_URL`; tests use PGlite. Migrations live in `db/migrations` and run via `npm run db:migrate`, never on a request path.
- **The suite pins a timezone** (`vitest.config.ts` → `America/Los_Angeles`, i.e. west of UTC, overridable with `TZ=`). Day-key bugs are invisible on a UTC host: feeding the day's UTC midnight to a process-local `getDay()` answers about the previous day only west of UTC. Use `npm run test:tz:utc` / `test:tz:tokyo` / `test:tz:east` to check the other directions. `src/lib/timezone.test.ts` asserts the pin is in force.
- Database drivers (`pg`, PGlite) are imported dynamically inside `src/db/index.ts`, and only API routes touch the database, so nothing server-only reaches a client bundle.
- All database initialization logic moved into `src/db/drizzle.ts` with lazy `initDb()` export to prevent top-level module evaluation in client components.
- **Supabase Auth** is now the primary authentication system (migrated from custom JWT).

## Work State

### Completed ✅
- **Test Suite**: 486 passing tests across 42 files, green in six timezones. Integration tests invoke the real route handlers; unit tests cover the pure logic (schedule, rotation, scoring, transitions, streaks, the day boundary).
- **Chore Generation P0 — schema** (`db/migrations/003_generation.sql`): `jobs.generation_slot` plus the partial unique index on `(list_id, slate_task_id, generation_slot)` (immutable generator stamp, never `assigned_to`); `slates.assignment_mode` (`rotate`/`all`/`pool`); `slate_tasks` ids are order-independent `stask-<slate>-<task>` behind a unique `(slate_id, task_id)`, with existing jobs remapped; `rotations.interval_days` renamed to `holds_for` and every row set to 1 (read as occurrences, not days); `scheduler_runs`/`run_units` tables for the future tick; `lists` status constraint (`active`/`closed`/`archived`); backlog index; `households.restricted_board_scope`.
- **Chore Generation P1 — converge** (`src/lib/slateAutoGen.ts`): `generateForSlateDay()` plans the day's set, then creates the list and its jobs in one transaction with `on conflict do nothing`. It never tops up an existing list (ticks create; reconcile tops up), it returns everything it created including unassigned pool jobs (gap #2 fixed), and distribution honours `assignment_mode`. The tasks PUT now diffs instead of deleting and re-inserting, so a reorder keeps ids, `points_override` and every job that points at them. `src/lib/jobCompletion.ts` is the single implementation of "done" (status, `completed_at`, history, points paid once), used by the job route and ready for the tick.
- **Chore Generation P3 — recurrence and modes** (`src/lib/rotation.ts`, `src/lib/slateConflicts.ts`, `src/lib/slateMode.ts`): rotation is occurrence-anchored — `rotationIndexFor(priorOccurrences, holdsFor, castLength)`, with the count derived from the slate's earlier lists (`countListsBefore`), so three people on a Tue/Fri slate no longer get one person on both days. Slates honour their own `schedule` (enforced inside `generateForSlateDay`, not just the sweep) and `shouldGenerateOnDate` measures weeks from a fixed Monday epoch (`weekIndexOfDate`) instead of Jan 1. `assignment_mode` has write paths (POST/PUT `/api/slates` + editor control) and the board renders turns in `rotate`, a flat cast in `all`, a note in `pool`. The gray fixed/rotating indicator comes from `detectFixedWeekdays` over the same projection the board uses. Same-day duplicates warn via `detectSlateTaskConflicts` (`{ conflicts, checkedOn }` on the tasks/tags PUT) and never dedupe. Preview functions take an occurrence list, not a date range.
- **Chore Generation P2 — day boundary** (`src/lib/schedule.ts`): `todayIn(timezone, now?)`, `localDateOf(instant, timezone)` and `startOfLocalDay(localDate, timezone)` are the only source of "which day is it"; they use `Intl` wall-clock parts, so DST days are 23/25 hours and no `+24h` arithmetic exists near the boundary. `shouldGenerateList(slate, localDate: string)` takes a `YYYY-MM-DD` key, `getHouseholdTimezone()` reads `households.timezone`, and `autoGenerateJobs(householdId, localDate?)` threads the household's local day into `generateForSlateDay()` (the UTC `dayKey()` is gone). No `::date` casts remain in the scheduling paths: a list's day is stored as that day's UTC midnight, exactly what `idx_lists_slate_start` folds, so list lookups compare a key computed in TypeScript.
- **Slate-to-List Auto-Generation**: `slateAutoGen.ts`, `rotation.ts`, `points.ts` with interval-based list generation.
- **Task Workflow Enforcement**: `jobStatus.ts` and `subtask.ts` enforce state transitions (`todo → doing → done`), history tracking, and point awarding.
- **Rotation UI**: Drag-and-drop assignment board (`RotationBoard.tsx`, `AssignmentCard.tsx`) with HTML5 drag API, responsive layout, and removal support (X button + drop zone).
- **Scoring Display**: `Leaderboard.tsx`, dashboard cards, and user profile views with streaks/progress bars.
- **Hybrid DB Architecture**: `src/db/drizzle.ts` now uses lazy initialization pattern; `next.config.ts` simplified (removed invalid experimental options).
- **Build Success**: `npm run build` completes successfully with Turbopack after moving all server-side DB logic to API routes and using dynamic imports in client components.
- **Database Service Layer**: `src/lib/db/service.ts` rewritten with consistent lazy initialization pattern for all database operations.
- **Repository Setup**: Both `main` and `production` branches pushed to GitHub (https://github.com/johngarciasre/choretle.git).
- **Reports API**: Implemented 5 report types (daily, done, task, member, wallboard) with real data queries via Drizzle ORM.
- **Swap Meet Marketplace**: GET returns rotation schedule; POST allows families to share slates via `swap_meet` table entries.
- **User Profile View**: Fetches user's assigned slates, active lists, current score, completed jobs with category info and streaks.
- **Task/Job View Details**: Task view shows name/details/status change affordance/comments/history; Job view shows truncated task info with workflow controls and auto-point awarding on completion.
- **Auth Middleware Enforcement**: Supabase Auth middleware properly enforces JWT/session tokens on `/api/*` routes (returns 401 for unauthenticated requests).
- **Swap UI Completion**: Rotation dropdowns wired to real API data; share slate functionality added with modal; POST creates `swap_meet` entries.
- **Team Management UI/API**: Teams can be created/assigned users/toggled; API endpoints for team creation, member assignment, and family settings updates.
- **Auth Migration (Custom JWT → Supabase Auth)**: Custom HMAC-based JWT system (`src/lib/auth.ts`) removed. Created `src/lib/supabase.ts` with Edge-compatible middleware client using `@supabase/ssr`. Updated signin/signup routes to use Supabase Auth API. Added signout route. Middleware verifies Supabase sessions and sets `x-user-id` header.
- **Consistent Header**: All pages now use `PageShell` with `NavBar` for consistent navigation across the app.
- **CRUD for Slates**: Slates list view has delete capability (hover to reveal trash icon); API routes use middleware headers (`x-family-id`).
- **CRUD for Tasks**: Task page has create/edit/delete modal UI with tag selection; POST/PUT/DELETE operations wired through API routes.
- **CRUD for Rotations**: New `/api/rotations` endpoint (GET/list, POST/upsert, DELETE); RotationBoard supports drag-and-drop between slates and removal via X button + drop zone.
- **Tags API**: Added PUT and DELETE methods to tags route; tasks API routes updated to use middleware headers.
- **Type Safety Pass**: Replaced `any` in pure utility functions (`points.ts`: `Subtask`, `JobLike`, `Slate`; `rotation.ts`: `Rotation`, `SlateTask`) and React state (`jobs/[jobId]/page.tsx`: `JobPhoto`). Drizzle-related casts intentionally left untouched (SQLite snake_case vs camelCase mismatch would introduce 184+ TS errors).
- **Dev Mode FamilyId Propagation**: All client-side pages now fetch familyId from `/api/auth/me` and pass it as a query parameter to API routes. Previously, several pages (`tasks/[taskId]`, `jobs/[jobId]`, `profile/[id]`, `reports`, `rotations`, `slates`) called APIs without familyId, which would fail in dev mode since middleware headers aren't set.

### Active 🚧
- **Chore generation: P0–P8 complete.** The design is `/home/fezzik/.opencode/plan/generation-trigger.md`; the checklist is fully ticked. **All of it is merged to `main` (`07c6b83`) and not yet pushed** — P0–P5 at `8c62cde`, P6 (reconcile), P7 (backlog/scope) and P8 (docs) after it. Nothing in the plan is left; the remaining work is its out-of-scope list (notifications, teams, swap meet, foreign keys, the role→authority sweep) plus two deferred items: `/api/schedules/generate` duplicates `/api/schedules/tick`, and the kiosk wallboard rolls over on the UTC day.
- **Chore generation P5 — the tick** (`src/lib/tick.ts`, `src/instrumentation.ts`): `runTick(now)` plans one `run_units` row per household per local day, claims with `for update skip locked` and a 10-minute lease (3 attempts, 5-minute backoff carried on `lease_expires_at`), and records counts plus any error on `scheduler_runs`. `runHouseholdDay(householdId, localDate, now)` is the single per-unit implementation (generation → per-slate catch-up → retirement) and isolates each phase, so a failing slate cannot skip auto-approval. A `failed` unit is revived while its day is current. Triggers: `instrumentation.ts` startup + 15 minutes behind `SCHEDULER_ENABLED=1` with an in-process re-entrancy guard, `POST /api/internal/tick` (shared secret, no tenant scope) and `POST /api/schedules/tick` (leader, own household). `db/migrations/004_scheduler_rls.sql` brings `run_units`/`scheduler_runs` into the tenant contract.
- **P4 landed** (`feat/retirement-lost`): `src/lib/retirement.ts` → `markLostJobs(householdId, localDate)` (superseded / `slate_inactive` / one-off `stale`; `under_review` auto-approves through `completeJob()`); `lost: []` in `jobStatus.ts`; lists close inside `generateForSlateDay`'s transaction (D14) and a dead slate's lists close from `lists`; kanban excludes lost, the dashboard excludes it from the percentage, reports carry it as its own column on all three tables; D12 colour map in `src/lib/statusColor.ts` with `Badge`, the reports pill and the kanban folded in.
- **Chore Generation P6 — reconcile on edit** (`src/lib/reconcile.ts`): `reconcileSlateToday(slateId, householdId)` creates today's list if the slate is due and there is none, tops up an existing list with generation's own `(list_id, slate_task_id, generation_slot)` conflict key (the one intended top-up, D21), updates `assigned_to`/`points`/`name` only on `UNTOUCHED` rows (no `job_history`, comments, photos or reviews), deletes an untouched job whose task was removed and marks a touched one `lost` (`removed_from_slate`), and never touches `done`/`under_review`/`lost`. Wired into the slate PUT, the tasks/tags PUTs and both rotation routes, returning `{ added, updated, removed, lost }` for the builder's inline summary. Not in the edit's transaction — idempotence is the guarantee, and an edit is the only thing that converges a stale day (the tick and "Generate now" never top up).
- **Chore Generation P7 — backlog and board scope** (`src/lib/backlog.ts`, `src/lib/boardScope.ts`, `src/components/BacklogSection.tsx`): past-due open work is split server-side on the household's clock (day keys, never instants) and rendered collapsed with colour-only counts on the kanban, the dashboard (leader and helper), `/my-jobs` and the profile. Non-leader payloads carry points and counts but no completion rate (D10); the board is chosen by credential (`canAuthor`) so a PIN session is restricted whatever its role says, and `restricted_board_scope = 'household'` widens **reads** to the whole household while writes stay personal.
- **Chore Generation P8 — docs** (`docs/CHORE_PIPELINE_GAPS.md`, `docs/CHORE_GENERATION.md`, `scripts/seed.mjs`): the gaps doc is now a status document naming what runs and what still does not, the quick start explains the four triggers, and the seed produces a household whose tick visibly generates work.
- **Post-P3/P4 review hardening** (`feat/retirement-lost` → `fix/review-p3-p4`): schedule predicates now receive `calendarDateOf(key)` (local midnight) instead of the day's UTC midnight, which had been filtering task schedules against the wrong weekday on any host west of UTC; `autoGenerateJobs` refuses a future day (D8) and retirement bounds its "newer list" lookup; `completeJob` refuses `lost` (terminal); the one-off window is day-key arithmetic; `activeRotations` dedupes so the board and the generator share one cast; the legacy projection aligns on `createdAt`; swap-meet uses the household's local day. `reports?type=daily` moved off `::date`. `src/__tests__/review-fixes.test.ts` pins each one.

### Blocked ❌
- "(none)"

## Next Steps (Active)
1. **Push `main`**: 26 commits ahead of `origin/main`, all local, needs an explicit go-ahead. The phase branches (`feat/day-boundary`, `feat/recurrence-modes`, `feat/retirement-lost`, `fix/review-p3-p4`, `feat/generation-tick`, `feat/reconcile-backlog-docs`) are fully contained in `main` and safe to delete once the push lands. **Never** push `production` without permission; it is untouched.
2. **Next feature work, in priority order**: notifications and the auto-approval digest (P4/P5 built the seams: `job_history` rows plus `run_units` counts); then the `memberships.role` → leader/helper authority sweep (D26), which the new code already avoids depending on.

## Next Steps (Future)
1. **Supabase Deployment**: Set up a Supabase project for auth and configure the credentials (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`). The data layer stays SQLite until a shared database replaces it.
2. **Email Verification & Magic Links**: Enable email confirmation flows in Supabase dashboard as desired.
3. **Feature Expansion**: Add more views/reports or integrations based on user feedback.

## Relevant Files
- `src/db/drizzle.ts`: Lazy SQLite initialization, schema creation and runtime migrations
- `next.config.ts`: Minimal config ensuring native modules are not bundled for client components
- `src/lib/db/service.ts`: Server-only service layer (only used via API routes)
- `src/lib/supabase.ts`: Supabase Auth setup with Edge-compatible middleware client
- `src/middleware.ts`: Supabase session verification, sets x-user-id/x-family-id headers
- `src/app/api/*/*/route.ts`: All database operations now go through these server-only endpoints
