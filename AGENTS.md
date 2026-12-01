# Choretle

Choretle is a multi-household SaaS: Postgres is the only data layer, the **household** is the
tenant, and children sign in with a PIN rather than an email.

**Start with `STATUS.md`.** This file holds what stays true; the live work state, known gaps and next
steps live in `docs/agents/`, so a session that only needs to write code does not read a status
report on every turn.

## CRITICAL RULES

- **NEVER** write to `production` — not the remote branch, not the local branch. No merge, no reset,
  no `branch -f`, no fast-forward, no push, no promotion of any kind, and **no permission prompt
  changes this**. Promotion is a human action performed on GitHub. `production` is read-only: inspect
  it if you must, change nothing.
- **NEVER** use `--force` or `-f` on any git push — ever.
- Check which branches exist and what is ahead/behind before pushing anywhere except `main`.
- Work on a branch, never commit directly to `main` while a phase is in flight.

## Stack

- Next.js 16.3 with App Router, Turbopack, React 19, TypeScript (strict), Tailwind CSS v4, Vitest.
- **Postgres only** — `pg` via `DATABASE_URL`, PGlite in tests. **No ORM**: `src/db/index.ts` is a
  small async `prepare()` shim (`get`/`all`/`run`) over the driver, which is imported dynamically so
  nothing server-only reaches a client bundle. Drizzle was removed; do not reintroduce it.
- Migrations are numbered SQL in `db/migrations`, applied by `npm run db:migrate` (or automatically
  outside production) — never on a request path.
- Supabase Auth for adults; PIN sessions (`kind = 'kid'` / `'tablet_adult'`) for everyone else.

## The two axes that decide permissions

Do not collapse these (see the plan's D26/D27):

| Question | Ask |
|---|---|
| May this session **author** (configure slates, edit chores, change settings)? | `canAuthor(auth)` — leader only, adult session only |
| May this session see or touch **another person's work**? | `isRestrictedSession(auth)`, widened by `households.restricted_board_scope` (D13) |

A PIN session can belong to a membership whose role is `parent`; it is still restricted. New code
never branches on `role === "child"` / `"parent"`.

## Time

A **day is a `YYYY-MM-DD` string**, never a `Date` cast to a date:

- `todayIn(householdTz)` / `localDateOf(instant, tz)` / `startOfLocalDay(key, tz)` /
  `addDaysToLocalDate(key, n)` from `src/lib/schedule.ts`.
- **Schedule predicates take `calendarDateOf(key)`** (local midnight). Handing `shouldGenerateOnDate`
  the day's UTC midnight asks about the previous weekday on any host west of UTC — that bug shipped
  once.
- A list's day is stored as that day's **UTC midnight**, because `idx_lists_slate_start` folds
  `(start_date at time zone 'UTC')::date`. Keep it that way.
- No `+24h` arithmetic near a boundary, and no `::date` in a scheduling query.
- **The suite pins `TZ=America/Los_Angeles`** (`vitest.config.ts`). Day-key bugs are invisible on a
  UTC host. `TZ=Asia/Tokyo npx vitest run` must also be green; `npm run test:tz:utc` /
  `test:tz:tokyo` / `test:tz:east` check the rest.

## Commands

```bash
npm run dev          # dev server
npm run build        # production build (expect 3 known Turbopack edge warnings — see STATUS)
npm run test:run     # the gate; TZ=Asia/Tokyo npm run test:run also
npm run db:migrate   # needs DATABASE_URL
node scripts/seed.mjs  # seed a dev database (PGLITE_PATH=... for a scratch file)
```

## Conventions

- API routes are the only place that touches the database; never in a client component.
- DB rows are snake_case; normalise to camelCase at the boundary.
- Statuses become colours **only** through `src/lib/statusColor.ts` (D12).
- `src/lib/jobCompletion.ts` is the single implementation of "done" and the only place points are
  awarded.
- Tests: integration tests drive real route handlers through `TestHarness` (PGlite); unit tests sit
  beside the module. `resetDb()` between cases. Build dates from `todayIn(zone)` /
  `addDaysToLocalDate`, never from the machine clock.
- **No new code without a test that fails without it.**
