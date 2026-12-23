# How Chores Appear

A short operator's guide to chore generation: what creates work, when, and what
to press when you are looking at an empty board.

There are no screenshots here on purpose. This repository has no screenshot
capture tooling, and the older walkthrough in `docs/quick-start/` predates the
scheduler, so it cannot be reused without going stale.

## The shape of it

- A **slate** is the unit of recurrence: "Kitchen reset", every weekday; "Bins",
  Tuesdays and Fridays. Its own `schedule` decides the days, falling back to
  `frequency` / `interval` when it has none.
- A **list** is one slate's work for one local day. Every slate gets at most one
  list per day — a unique index enforces it.
- A **job** is one person's copy of one task on that list. `slates.assignment_mode`
  decides who gets one: `rotate` (one owner per occurrence), `all` (every cast
  member gets their own) or `pool` (unassigned, first to claim).
- Generation **converges**: it inserts what is missing and never edits or deletes
  a row a person has touched. Running it twice for the same day is free.

## What triggers it

| Trigger | Where | Notes |
|---|---|---|
| The timer | `src/instrumentation.ts` | One tick at startup, then every 15 minutes. Requires `SCHEDULER_ENABLED=1`; a no-op under `vitest` and `next build`. |
| "Generate now" | Dashboard, leaders only | `POST /api/schedules/tick`. Same per-household work the timer does, on demand. |
| Internal endpoint | `POST /api/internal/tick` | Header secret from `SCHEDULER_TOKEN`; refuses every request when unset. For a CronJob or a manual prod nudge. |
| A slate or rotation edit | `PUT /api/slates/[id]`, the tasks and tags `PUT`s, the rotation routes | Reconciles **today's** list in the same request and returns `{ added, updated, removed, lost }`, which the slate builder shows as "2 chores added, 1 removed". |

`SCHEDULER_ENABLED` is off by default everywhere, because a dev laptop pointed at
a shared database must not generate chores for other people's households. Set it
in `.env.local`, or press "Generate now" instead. Both are documented in
`.env.example`.

### One day's work

The timer, the endpoint and the button all run the same
`runHouseholdDay(householdId, localDate)`:

1. **generate** — create today's lists for slates that are due today.
2. **catch up** — for a slate that missed its last occurrence (an outage, a
   deploy), create that occurrence too. At most one occurrence per slate.
3. **retire** — open work the calendar has moved past becomes `lost`, except
   `under_review`, which is auto-approved and keeps its points.

Each household gets one `run_units` row per local day, claimed with a lease, and
every run is recorded on `scheduler_runs`. The leader dashboard prints "Scheduler
last ran …" (and the last error, if any).

### Generation only targets the household's current day

`households.timezone` decides which day that is. A first tick for a household in
`America/Los_Angeles` may land on a different date than a household in
`Asia/Tokyo`, and both are right. Backfilling old days is deliberately not
implemented: with retirement running, a backfilled chore would be `lost` almost
immediately.

## Seeing it work on a fresh database

```bash
# Postgres
docker compose up -d postgres
DATABASE_URL=postgres://choretle:choretle@localhost:5432/choretle npm run db:migrate
DATABASE_URL=postgres://choretle:choretle@localhost:5432/choretle AUTH_MODE=dev npm run seed

# or embedded, no container
PGLITE_PATH=./data/pglite AUTH_MODE=dev npm run seed
```

`npm run seed` applies any pending migration itself, then builds five demo
households. Each one gets three slates: a daily `rotate` slate, a Tue/Fri slate,
and an `all`-mode slate. Only the daily slate ships with today's list pre-built —
the other two are left empty, which is the point. The seeded list also carries
review-queue data: every household gets an approved completion, Brady and Modern
Family's verify-required chore adds a pending completion, and every household
with an open daily chore gets a pending takeover. Brady and Modern Family also
get the second takeover row, an expired one on the chore that is now under
review — Partridge and Bower have just one open chore, and Micelli's single
daily chore is already done.

Sign in as a leader, then either press **Generate now** or start the app with
`SCHEDULER_ENABLED=1` and wait for the next tick. The `all`-mode slate appears
immediately as one job per cast member; the Tue/Fri slate waits for its day.

## What deliberately does not happen

- **No external notifications.** Auto-approvals are recorded in `job_history`,
  counted on the run, and published to the in-app inbox; nothing is pushed by
  email, chat or web push. A fresh seed also writes sample inbox rows so the
  bell and `/notifications` page have something to show before the first tick.
- **The tick never tops up a list that already exists.** Otherwise a deleted chore
  would reappear within fifteen minutes and "delete" would stop meaning anything.
  Reconcile on edit is the only top-up path; a failed reconcile is reported to the
  leader rather than silently repaired by the next tick.
- **A deleted slate is not archived.** Its open work is retired as
  `slate_inactive` on the next tick and its lists are closed, but there is no
  soft delete, no foreign key and no confirmation dialog. See
  [CHORE_PIPELINE_GAPS.md](CHORE_PIPELINE_GAPS.md).
- **No screenshots, no video.** Nothing in this repository can capture a UI.

Two things are known and left alone on purpose: `POST /api/schedules/generate`
now duplicates `/api/schedules/tick` (tests use it, no UI does), and the kiosk
wallboard still rolls over at the UTC day boundary rather than the household's.

## Where the code is

| File | What it owns |
|---|---|
| `src/lib/schedule.ts` | The day boundary: `todayIn`, `localDateOf`, `startOfLocalDay`, `calendarDateOf`, `shouldGenerateOnDate` |
| `src/lib/slateAutoGen.ts` | The plan and the converge insert: `planSlateJobs` → `generateForSlateDay` → `autoGenerateJobs` |
| `src/lib/rotation.ts` | Occurrence-anchored rotation, and the fixed/rotating weekday projection |
| `src/lib/reconcile.ts` | `reconcileSlateToday`, the one intended top-up |
| `src/lib/retirement.ts` | `markLostJobs` and `retireJob` |
| `src/lib/tick.ts` | `runTick` (plan, claim, record) and `runHouseholdDay` |
| `src/lib/backlog.ts` | The "older than today" split, computed server-side |
| `src/lib/statusColor.ts` | The only place a status becomes a colour |
| `scripts/seed.mjs` | The demo data described above |
