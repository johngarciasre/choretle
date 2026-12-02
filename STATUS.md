# Status — read this first

The live work state. `AGENTS.md` holds what stays true; this file changes every session.

**As of 2 Dec 2026 (UTC):** ownership, takeovers and the review queue **P0–P5 are complete and
reviewed; the plan is complete and merged to `main`** (`b76c75e`). `main` now includes the baseline
commits that fixed its red suite and anchored the week fixtures; `production` is untouched. P5
ships the queue: a flat camelCase contract gated to adult approvers, kind tabs and all five status
filters, a reject note in history, requester Withdraw on the job page, completion decisions through
`PUT /api/reviews`, and completion rates leader-only in both the API and the reports page. P4 ships
expiry-before-retirement and the retirement freeze; P3 ships owner release. One user-facing seam is
recorded, not built: no UI calls `POST /api/jobs/[jobId]/takeover`, so a person still cannot ask to
take a chore from a screen (the plan's §10 listed no ask button).

- Design and settled decisions for the new work (O1–O11): `/home/fezzik/.opencode/plan/ownership-reviews.md`.
  Session handoff, the post-P5 gaps and the open decisions: `docs/agents/ownership-reviews-handoff.md`.
- Generation design (D1–D27): `/home/fezzik/.opencode/plan/generation-trigger.md`.
  Its checklist is fully ticked and its §0 records what each phase actually landed.
- What is unverified or deferred: `docs/agents/gaps.md`.
- What to do next: `docs/agents/next.md`.

## Test suite

**602 tests across 48 files on `feat/reviews-queue`.** Green in the pinned
`America/Los_Angeles` and in `Asia/Tokyo`. `main` itself is still at `2d965df`, and its suite is red
until the baseline commits land. `npm run build` clean apart from three known Turbopack warnings
(see gaps).

Integration tests invoke the real route handlers; unit tests cover the pure logic (schedule,
rotation, scoring, transitions, streaks, the day boundary, backlog split).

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

## Recent history worth keeping

- **Ownership/reviews P0–P5** are complete and merged to `main` at `b76c75e` (P0 schema + single
  writer, P1 completions, P2 takeovers, P3 owner release, P4 expiry + retirement freeze, P5
  queue/docs/seed); `production` untouched. The remaining seams are in `docs/agents/next.md` §4 and
  the handoff.
- **Generation P0–P8** merged to `main` (P0–P5 at `8c62cde`, P6–P8 after it). The phase branches
  (`feat/day-boundary`, `feat/recurrence-modes`, `feat/retirement-lost`, `fix/review-p3-p4`,
  `feat/generation-tick`, `feat/reconcile-backlog-docs`) are all contained in `main` and safe to
  delete.
- Three review passes over P3–P7 found bugs that had already passed their own green suites —
  most had a regression test added. That is why every phase gets reviewed before the next starts.

## `production`

Local and `origin/production` are both at `de86dba`, far behind `main` (it predates all of the
chore-generation work). It is a read-only mirror: **never write to it**, local or remote. Promotion is
a human action on GitHub.
