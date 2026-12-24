# Chore Pipeline Gaps — Status

**Status:** rewritten for generation **P8** (Nov 30, 2026). This document reports
what the code does now, not what it was missing.

**Originally written:** Nov 29, 2026, as an audit of an app in which nothing
created chores.

**Plan of record (archived):** `/home/fezzik/.opencode/plan/archive/generation-trigger.md`. Its header
puts notifications, teams, swap meet, slate archival, foreign keys and the
role→authority vocabulary sweep **out of scope**, and that is exactly the boundary
of what is still open here.

## How to read this

The original audit found five gaps. Two of them — #1 "nothing triggers generation"
and #2 "generation under-reports" — are closed and are described below as they
behave today. The other three, plus the cross-cutting schema note, are **not**
fixed and were never in the plan's scope; they are kept here, honestly labelled,
so nobody has to rediscover them.

For the operational picture — what runs when, and how to make chores appear on a
fresh database — read [CHORE_GENERATION.md](CHORE_GENERATION.md) instead. This
file is the list of what is still missing.

---

## Closed ✅

### 1. Nothing ever triggers job generation — closed

The old complaint: `POST /api/schedules/generate` was the only entry point, no UI
called it, and a family that set everything up correctly got an empty board
forever.

What runs now:

| Trigger | Entry point | Scope |
|---|---|---|
| Startup + every 15 minutes | `src/instrumentation.ts` → `runTick` | Every household with a due day, one `run_units` row each |
| "Generate now" (dashboard) | `POST /api/schedules/tick` | The caller's household; leaders only |
| Internal / CronJob | `POST /api/internal/tick` | Any household; shared secret, refuses when the secret is unset |
| A slate or rotation edit | Slate and rotation routes → `reconcileSlateToday` | Today's list for the edited slate, inside the same request |

Supporting pieces the original document asked for:

- **The `lists` uniqueness prerequisite is in place.** `idx_lists_slate_start` is
  a unique index on `(slate_id, (start_date at time zone 'UTC')::date)`, and
  generation inserts with `ON CONFLICT DO NOTHING` then treats the lost race as
  "another writer owns this day". Two ticks cannot both create the same list.
- **The claim protocol is leased.** `run_units` is claimed with
  `FOR UPDATE SKIP LOCKED` and a 10-minute lease; a crashed unit is reclaimed and
  retried at most three times before it is recorded as failed. A failed unit for
  the *current* day is revived by the next tick, so one bad run does not cost the
  household the rest of the day.
- **Runs are recorded.** `scheduler_runs` carries counts and any error, and the
  leader dashboard shows the last run. A timer that dies is visible rather than
  silent.

Two options from the original table were **not** taken, on purpose:

- **Lazy generation on read (option A) is not implemented.** A `GET` does not
  write. It would add a write path to every dashboard load, need its own locking,
  and pay generation latency in the reader's request. The tick plus the button
  covers the same ground.
- **External cron (option B) exists but is not wired up.** `POST
  /api/internal/tick` is the endpoint a CronJob would call; nothing in
  `deploy/` schedules it today.

Known limitation, restated because it is easy to over-read: the `SKIP LOCKED`
claim has **no real concurrency test**. PGlite serialises statements, so the test
would pass without the clause. The protocol rests on the SQL being the documented
idiom and on the in-process re-entrancy guard in `instrumentation.ts`.

### 2. Generation under-reports what it created — closed

The old complaint: the no-rotation branch inserted jobs and then `return []`, so
`count` lied about a slate that created work.

`generateForSlateDay` now returns `{ created, existing, unassigned }`, where
`created` includes unassigned pool jobs with `assignedTo` undefined. Every count
in the system is built on that: `scheduler_runs.jobs_created`, the numbers
"Generate now" prints, and the summary reconcile returns to the slate builder.
`src/__tests__/generation.test.ts` pins the pool case specifically.

### What else arrived with those two

Not part of the original audit, but it changes the answers below, so it is worth
stating once:

- **Reconcile on edit** (§8/D7): the slate builder's save now converges *today's*
  list in the same request and says what changed.
- **Retirement** (§7): open work a slate has moved past becomes `lost`
  (`superseded`), one-off chores expire after three days (`stale`), a deactivated
  or deleted slate's work is retired as `slate_inactive`, and unreviewed
  `under_review` work is auto-approved. Points move through exactly one function,
  `completeJob()`, so nothing pays twice.
- **The day boundary** (§3): `todayIn` / `localDateOf` / `startOfLocalDay` are the
  only source of "which day is it", in the household's timezone; no `::date`
  casts remain in the scheduling paths.
- **Slates honour their own schedule**, so a Tue/Fri chore is a Tue/Fri slate, and
  a slate whose tasks are all filtered out for a day leaves no empty list.
- **Assignment modes**: `rotate`, `all` (every cast member gets their own copy)
  and `pool` (unassigned, first to claim).
- **Occurrence-anchored rotation**: the counter advances per generated occurrence,
  counted from the slate's earlier lists, so three people on a Tue/Fri slate no
  longer get one person on both days.
- **Backlog split server-side** on all four surfaces, with colour-only counts.
- **No completion rate for a restricted session**; `restricted_board_scope` gates
  how much of the household's board a restricted session can read, and reads widen
  while writes stay personal.

---

## Still open ❌

### 3. Teams exist but participate in nothing

Unchanged, and out of scope by the plan. `teams` and `team_members` hold a name, a
logo and a member list; nothing in the pipeline reads them. Assignment is always
exactly one `user_id` per rotation row, and `slates.assignment_mode` distributes to
a **cast of people**, never to a team.

Every team control still promises a mechanism that does not exist. The original
options stand: delete teams, relabel them as an organisational grouping, or make
them an assignment target (which needs a "one shared job vs one job each" rule
first — the modes added since make that rule easier to express, not decided).

### 4. Deleting a slate orphans everything it produced — partly mitigated

What has changed: the damage is no longer permanent or invisible. On the next
tick, `markLostJobs` retires any open job whose slate row is gone (reason
`slate_inactive`, with a `job_history` row) and closes those lists, so deleted
work stops counting as current on the dashboard, the kiosk and the reports. That
is a status, not a deletion: `done` jobs keep their points, which is the point.

What has not changed, and is out of scope by the plan:

- there is still **no foreign key** from `lists` / `jobs` to `slates`;
- there is still **no archive or soft delete**, no `deleted_at`, and the slates
  list still deletes immediately with no confirmation and no count of the work
  that exists;
- `DELETE /api/slates/[slateId]` still removes the slate's tasks, tags and
  rotations, so completed history can no longer be traced back to the slate that
  produced it.

### 5. Slate sharing has no way to receive a shared slate

Unchanged, and out of scope by the plan. `POST /api/swap-meet` records a
`pending` row; there is no accept action and nothing copies a slate across
households, so the requesting family still receives nothing. The rotation-swap
half of Swap Meet does work.

### Cross-cutting: the schema still trusts the application (half closed)

- **Uniqueness: done.** One list per slate per UTC-folded day, enforced by the
  index rather than by a read-then-write check.
- **Foreign keys: still absent.** `lists`, `list_tasks`, `jobs`, `job_history`,
  `swap_meet` and `slate_tasks` declare none, and neither do the scheduler's own
  `run_units` / `scheduler_runs`. Correctness rests on `WHERE household_id = ?`
  and on routes re-checking ownership (`reconcileSlateToday` re-reads the slate and
  compares household ids; the kanban and dashboard queries are tenant-scoped).

So the second half of the original prerequisite — "decide deliberately what
happens to jobs when a slate or a task disappears, and encode it in the schema" —
is encoded in **behaviour** (retirement and reconcile, with recorded reasons)
rather than in DDL. That is a documented trade-off, not an oversight, but it means
a hand-written `DELETE` against the database can still orphan work.

---

## Deferred on purpose

Two items were found during the generation work and deliberately left alone; both
are cheap, neither is scheduled:

1. **`POST /api/schedules/generate` now duplicates `POST /api/schedules/tick`.**
   It generates for a household without creating a run unit or a run record.
   The integration tests use it; no UI does. Deleting it means rewriting those
   tests to drive the tick, which is the right end state.
2. **The kiosk wallboard still rolls over on the UTC day boundary.** Its query
   compares `created_at::date = now()::date`, which is the same class of bug the
   scheduling paths no longer have. The wallboard is outside the scheduling paths,
   so P2 did not touch it.

## How to check these claims

- `npm run seed`, then "Generate now" — see
  [CHORE_GENERATION.md](CHORE_GENERATION.md).
- Tests: `src/__tests__/generation.test.ts` (converge, pool counts),
  `tick.test.ts` (plan/claim/lease/run record), `reconcile.test.ts` (edit-in-place),
  `retirement.test.ts` (`lost`, auto-approval, dead slate), `p7-backlog.test.ts`
  (the four backlog surfaces, restricted scope), `generation-schema.test.ts`
  (indexes and constraints).
- Docs: `docs/CHORE_GENERATION.md` for the runtime picture.

## Summary of decisions needed

| # | Question | Status |
|---|---|---|
| 1 | Auto-generate chores, or ask the leader to press a button? | **Answered** — a timer plus a button. No lazy generation on read |
| 2 | Does the generation response count assigned work or created work? | **Answered** — created, unassigned included (`unassigned` is reported separately) |
| 3 | Is a team an assignment target or a profile grouping? | Open. Out of scope by the plan; delete or relabel until it is one |
| 4 | Is a slate a template or a record of work done? | Open. Open work is retired, but there is no archive and no foreign key |
| 5 | Is cross-household sharing real? | Open. Still records requests and delivers nothing |
| — | Do we add foreign keys? | Open. Uniqueness was added; keys were not |
