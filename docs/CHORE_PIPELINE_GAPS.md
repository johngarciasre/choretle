# Open Questions — Chore Creation & Assignment Pipeline

**Status:** discussion doc, nothing here is decided
**Written:** Nov 29, 2026
**Audience:** whoever owns the chore pipeline next (product + code)

This document exists because an audit of the chore workflows found five places where the
behaviour does not match what the UI, the docs, or the schema imply. Each item below explains
the situation in plain terms and lays out the realistic options with their trade-offs. None of
it is a bug report against a spec — the spec is what we're missing.

### Already fixed

The tag bug is resolved, listed here so the picture is complete: the task create/edit screens
sent the tag list as `tags` while `POST /api/tasks` only read `tagIds`, so tags chosen in the UI
were silently discarded. Both screens now send `tagIds` (`src/app/tasks/new/page.tsx`,
`src/app/tasks/[taskId]/page.tsx`). The collection `PUT /api/tasks` handler is still strict about
`tagIds` while `/api/tasks/[taskId]` accepts either spelling — a small inconsistency worth
collapsing if we touch that code again.

---

## 1. Nothing ever triggers job generation

**What the app implies:** a family creates tasks, groups them into slates, assigns people on the
rotation board, and chores show up on everyone's board according to the schedule. The dashboard
empty state says as much: *"Create tasks and slates, then generate a list to get started."*
(`src/app/dashboard/page.tsx:273`).

**What actually happens:** generation is a manual API call. `POST /api/schedules/generate`
(parent-only) is the sole entry point into `autoGenerateJobs()` (`src/lib/slateAutoGen.ts`).
Nothing in `src/app` or `src/components` calls it. The only callers in the repo are
`scripts/simulate-week.ts:268` and the integration tests. There is no cron in
`db/migrations`, no scheduler config in `next.config.ts`, no startup hook.

**Why it matters:** this is the core loop of the product. A family that completes setup perfectly
gets an empty board and no explanation. Everything downstream — rotations, streaks, points,
reports, leaderboards — is starved because no `lists` or `jobs` rows exist. It is the difference
between a working app and a demo.

**Options:**

| Option | How it works | Pros | Cons |
|---|---|---|---|
| **A. Lazy generation on read** | On `/api/dashboard` and `/api/jobs/kanban`, call `autoGenerateJobs(household, today)` before reading | No infrastructure, correct even after downtime, per-household | A `GET` performs writes; adds latency; concurrent requests can double-generate because the check-then-insert in `generateJobsFromSlate` is not atomic |
| **B. External cron** | systemd timer / k8s CronJob / hosted scheduler POSTs the endpoint nightly with a service credential | Writes stay off the request path; one place to monitor | Needs a deploy target and a service-token auth path that does not exist yet; a missed run means an empty morning |
| **C. Catch-up on login** | Generate for every day since the last generated list (bounded, e.g. 14 days) | Handles outages honestly — no silent gaps | Back-filling can resurrect stale assignments; needs a "how far back" policy |
| **D. "Generate now" button** | Dashboard button calling the existing endpoint | Five-minute fix, makes the feature testable by hand | Puts the burden on the parent every single day |

**Recommendation:** A + D together. Lazy generation makes the app correct without new
infrastructure; the button makes it debuggable. Add B later if we want chores waiting at 6am
without the first reader paying the cost.

**Prerequisite regardless of choice:** `lists` has no unique constraint on `(slate_id, start_date)`
and the pipeline has no foreign keys (see the cross-cutting note at the end). Concurrent
generation for the same slate/day can currently produce duplicate lists. Add the unique index and
switch the insert to `ON CONFLICT DO NOTHING` + re-select *before* relying on any automatic
trigger.

**Decision needed:** do we owe users chores they didn't ask for, or a button they must press?

---

## 2. Generation under-reports what it created

**What the app implies:** `POST /api/schedules/generate` returns `{ jobs, count }`, so the caller
can show "12 chores generated".

**What actually happens:** when a slate has no rotations configured, `generateJobsFromSlate`
does create the jobs — unassigned, status `todo`, which is exactly what the open-grab pool wants —
but then `return []` (`src/lib/slateAutoGen.ts:151`). `count` is `0` even though rows were
inserted.

**Why it matters:** anything that logs, reports, or tests on `count` is lying. It masked the
absence of a trigger in item 1, and it will mask failures later ("generated 0 — nothing to do"
when actually jobs appeared or silently did not).

**Options:**

| Option | Effect |
|---|---|
| **Return the created jobs** | Push `toGeneratedJob(job, targetDate)` in the no-rotation branch too, with `assignedTo` undefined. Small, honest, no schema change (**recommended**) |
| Return a richer summary | Split into `{ assigned, unassigned }` so callers can distinguish the two paths; useful if the UI ever shows a diff before applying |
| Leave it | Cheapest, but the count stays untrustworthy |

**Decision needed:** should the response describe *work assigned* or *work created*? They are
different numbers on rotation-less slates, and downstream tooling needs to know which one it holds.

---

## 3. Teams exist but participate in nothing

**What the app implies:** household settings include a `teams_enabled` flag, `/api/teams` offers
create/assign/toggle, and the family page surfaces teams. The obvious reading is "chores can be
assigned to a team."

**What actually happens:** `teams` and `team_members` (`db/migrations/001_init.sql:100-108`) hold
a name, a logo and a membership list. `rotation.ts` and `slateAutoGen.ts` never read them.
Assignment is always exactly one `user_id` per rotation row. Teams are a roster with a UI.

**Why it matters:** every team control in the app promises a mechanism that does not exist. That
is worse than a missing feature — a parent will set up "Kids" and expect work to land there.

**Options:**

| Option | Effort | Consequence |
|---|---|---|
| **A. Delete teams** | Low | Removes tables, route, flag and UI; the app gets smaller and stops lying. Loses any future team-rotation plan |
| **B. Keep, label honestly** | Low | Rename to "groups" or "labels", document that they are organisational only. Cheap but permanently explains itself |
| **C. Assign slates to teams** | Medium–high | Rotations gain an optional `team_id`; a slate is owned by a team, and the cycle runs across team members. Needs a rules decision: does the whole team share one job, or does each member get a copy? |
| **D. Team sub-rotation** | High | A slate rotates across teams *and* across members within a team (weekly team, daily person). Powerful, genuinely hard to reason about in the UI |

**Recommendation:** decide whether team-based fairness is a product goal before building
anything. If yes, do C and define the "one shared job vs. one job each" rule first — that
decision ripples into points, streaks and the kanban. If no, do A; carrying a dead abstraction
costs more than deleting it.

**Decision needed:** is a team an assignment target, or just a profile grouping?

---

## 4. Deleting a slate orphans everything it produced

**What the app implies:** the slates list has a hover-to-delete trash icon. Deleting a slate
reads as "this chore bundle is gone."

**What actually happens:** `DELETE /api/slates/[slateId]` removes `slate_tasks`, `slate_tags`,
`rotations` and the slate row (`src/app/api/slates/[slateId]/route.ts:107-111`). Generated
`lists` and their `jobs` survive — they reference the slate only by a loose `slate_id` string with
no foreign key. Old jobs keep showing on people's boards, in reports and in points totals, but
cannot be traced back to anything and cannot be regenerated.

**Why it matters:** reports, leaderboards and streaks are built on completed jobs. There is a real
conflict between "delete my slate" and "my kids' points history stays true." Today we get the
worst version: the slate vanishes, the audit trail half remains.

**Options:**

| Option | Behaviour | Risk |
|---|---|---|
| **A. Archive / soft delete** | Add `deleted_at` (or reuse `is_active`); stop generating, keep history, hide from slates UI | Lowest risk, needs a filter in every slate query (**recommended**) |
| **B. Block deletion when jobs exist** | `409` with "archive this slate instead" | Simple and honest, but a dead end for a parent who really wants it gone |
| **C. Cascade delete** | Remove lists, jobs, comments, history, and reverse awarded points | Destroys history and silently changes people's scores — do not do this without a loud confirmation and a points reconciliation |
| **D. Delete future, keep past** | Delete lists/jobs with `status != 'done'`, keep completed ones | Good compromise, more code; leaves the same orphan problem in miniature |

**Recommendation:** A, plus a confirmation that states plainly how many jobs already exist. Add
D's rule only if a family actually complains about clutter.

**Decision needed:** is a slate template or a template *and* the record of what it caused?

---

## 5. Slate sharing has no way to receive a shared slate

**What the app implies:** Swap Meet offers a share dialog — pick a household id, select slates,
send. The page reports "Slate(s) shared successfully!"

**What actually happens:** `POST /api/swap-meet` inserts rows into `swap_meet` with
`status = 'pending'` (`src/app/api/swap-meet/route.ts:86`). `GET /api/household/swap-meet` lists
them. There is no `PUT`/`PATCH`, no accept action, and nothing that copies a slate's tasks across
households. The requesting family receives nothing, ever. (The other Swap Meet feature — swapping
two rotation entries between members — does work; it is the cross-household half that is inert.)

**Why it matters:** multi-household sharing is part of the product thesis. Shipping a control that
claims success and delivers nothing is the failure mode most likely to burn a user.

**Options:**

| Option | Effect |
|---|---|
| **A. Implement accept/copy** | A receiving parent accepts a pending entry; server deep-copies `slates` + `slate_tasks` + `slate_tags` into the requesting household as a new slate with a `copied_from` marker. Tasks must be copied too (they are household-scoped), so tag auto-include rules need their own copy/map decision |
| **B. Template library instead of household-to-household** | Publish slates to a shared catalogue, any household imports one. Sidesteps trust/permission questions between two families and is a better growth story |
| **C. Remove the share UI, keep rotation swaps** | Honest, zero effort. The page becomes "swap my chores" only |
| **D. Keep as a request log** | Leave the rows, label it "request sent — awaiting the other family", and treat acceptance as a future feature. Only honest if the UI stops implying delivery |

**Recommendation:** C now if nobody is working on sharing this quarter; B if sharing is on the
roadmap, because accepting slates directly from an arbitrary household id requires a trust model
(what stops someone guessing an id and pulling a stranger's chores?) that a public template
catalogue avoids entirely.

**Decision needed:** is cross-household sharing real, or is it a placeholder we should remove?

---

## Cross-cutting: the schema trusts the application completely

None of `lists`, `list_tasks`, `jobs`, `job_history`, `swap_meet` or `slate_tasks` declare foreign
keys, and `lists` has no unique constraint on `(slate_id, start_date)`. Today's correctness rests
entirely on application-level `WHERE household_id = ?` checks and on a read-then-write existence
check in `generateJobsFromSlate`.

That is load-bearing for items 1 and 4 above, and for anything concurrent. Two prerequisites
before automation goes in:

1. `unique (slate_id, start_date)` on `lists`, with generation using `ON CONFLICT DO NOTHING` then
   re-select.
2. Decide deliberately what happens to jobs when a slate or a task disappears, and encode that in
   the schema (FK with `ON DELETE SET NULL` / `RESTRICT`) rather than in prose.

---

## Summary of decisions needed

| # | Question | Recommendation |
|---|---|---|
| 1 | Auto-generate chores, or ask the parent to press a button? | Both: lazy on read + a manual button; add cron after |
| 2 | Does the generation response count assigned work or created work? | Created — return all jobs, `assignedTo` null when unassigned |
| 3 | Is a team an assignment target or a profile grouping? | Answer this before building either; delete if it's only a grouping |
| 4 | Is a slate a template or a record of work done? | Template — archive rather than cascade-delete |
| 5 | Is cross-household sharing real? | Remove the share dialog now, or build a template catalogue instead |
| — | Do we add FKs and the uniqueness constraint? | Yes, before any automatic generation |
