# Chore generation — what each phase landed

Historical record of the P0–P8 effort (Nov 2026). **The design and its settled decisions D1–D27 are
in `/home/fezzik/.opencode/plan/archive/generation-trigger.md`**, whose §0 has the per-phase detail and the
checklist. This file is the short map: what lives where, so you can find a module without reading the
whole plan.

Read `STATUS.md` first if you only want to know how it works today.

## By phase

| Phase | Commit(s) | Module |
|---|---|---|
| P0 schema | `8cfb953` | `db/migrations/003_generation.sql` — `jobs.generation_slot` + partial unique index, `slates.assignment_mode`, order-independent `slate_tasks` ids, `rotations.holds_for`, `scheduler_runs`/`run_units`, lists status constraint, backlog index, `households.restricted_board_scope` |
| P1 converge | `9d23514` | `src/lib/slateAutoGen.ts` (`generateForSlateDay`), `src/lib/jobCompletion.ts` (`completeJob`), tasks PUT becomes a diff |
| P2 day boundary | `93b8b21` | `src/lib/schedule.ts` (`todayIn`, `localDateOf`, `startOfLocalDay`), `shouldGenerateList` takes a key |
| P3 recurrence/modes | `648d3a5` | `src/lib/rotation.ts` (`rotationIndexFor`), `src/lib/slateConflicts.ts`, `src/lib/slateMode.ts`, `weekIndexOfDate` |
| P4 retirement | `37d217e` | `src/lib/retirement.ts` (`markLostJobs`, `retireJob`), `lost` terminal, `src/lib/statusColor.ts` |
| P5 the tick | `8fbb644` | `src/lib/tick.ts` (`runTick`, `runHouseholdDay`), `src/instrumentation.ts`, `POST /api/internal/tick`, `db/migrations/004_scheduler_rls.sql` |
| P6 reconcile | `30f997a` | `src/lib/reconcile.ts` (`reconcileSlateToday`) |
| P7 backlog/scope | `5d75c7e` | `src/lib/backlog.ts`, `src/lib/boardScope.ts`, `src/components/BacklogSection.tsx` |
| P8 docs | `c718692` | `docs/CHORE_PIPELINE_GAPS.md`, `docs/CHORE_GENERATION.md`, `scripts/seed.mjs` |

## Review passes that changed behaviour

Each of these was found **after** the phase's own suite was green, and each has a regression test:

- **P3/P4** (`4b786b0`): schedule predicates were being handed the day's UTC midnight, so task
  schedules filtered against the wrong weekday west of UTC; `completeJob` paid a `lost` job; the
  one-off window mixed a UTC key with a local instant; duplicate rotation rows made the board and the
  generator divide by different casts. `src/__tests__/review-fixes.test.ts`.
- **P5** (`6ff52e4`): a `failed` unit was terminal for the day (one 15-minute blip cost the household
  every chore); one bad slate skipped retirement; an await outside the per-unit `try` could abort the
  whole run.
- **P6** (`f7112ed`): the converge-into-an-existing-list path had no test; a rotation moved between
  slates reconciled only the destination; a failed reconcile rendered as a clean save.
- **P7** (`d8ad2d0`): the dashboard branched on `role === "child"`, so a PIN session on a parent
  membership got the leader payload *and a percentage*; a shared board's cards all 404'd.

The lesson worth keeping: a green suite proved little about the day-boundary and permission axes.
That is why the suite pins a non-UTC timezone and why authority questions go through the two
predicates in `AGENTS.md`.
