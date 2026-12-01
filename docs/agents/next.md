# Next work, in priority order

Planning notes. `STATUS.md` says where things stand; this file says what to do next and where the
seams already are.

## 1. Auto-approval digest (smallest real feature)

Work that is submitted (`under_review`) and not reviewed auto-completes at the next interval (D11).
The **mechanism already exists** — this is delivery, not plumbing:

- `markLostJobs()` in `src/lib/retirement.ts` auto-approves through `completeJob()` and writes a
  `job_history` row with `action = 'auto_approved'` and a reason that names the cause.
- `run_units` / `scheduler_runs` already carry `jobs_auto_done` per household per day, so the count
  exists without querying.
- Open questions (the plan's §15): every leader or the whole household? Are helpers included? Which
  channel (the notification session owns this)?

**Suggested first step:** a read-only endpoint (`GET /api/reports?type=auto_approved&since=`), which
is useful with no delivery channel at all and makes the digest testable.

## 2. `memberships.role` → leader/helper authority sweep (D26)

The vocabulary still says `parent` / `child` in places where it means something else. Every module
added since P2 already avoids the problem — they test `canAuthor()` and `isRestrictedSession()` — so
this is mostly **deleting old reads**, not re-plumbing new ones.

Deferred surface, enumerated in the plan's §2:

- the check constraints on `memberships.role` and `sessions.kind`;
- the Parent/Child toggle in `src/app/household/HouseholdPage.tsx`;
- the role redirect in `src/app/auth/signin/page.tsx`;
- `docs/KID_AUTH_SPEC.md`.

**Do not start this without reading** the plan's "Role vocabulary and account shape" section: three
independent axes (authority, credential, PII policy) and the PIN-plus-restricted-PII account shape
**stays** — it is a classroom and housemate shape, not a child shape.

## 3. Cheap correctness wins, if you want a short session

- Prove the tick's `SKIP LOCKED` claim (see `gaps.md`) — a second `pg` connection behind a flag.
- Fold `/api/schedules/generate` into `/api/schedules/tick` and move its tests.
- Gate `GET /api/jobs?listId=` on `isRestrictedSession` like the detail route.
- Add the `restricted_board_scope` control to the household settings page.

## Out of scope for this codebase, deliberately

Notifications and delivery channels, teams, swap meet integration, slate deletion/archival, foreign
keys. They each need their own design pass; do not fold them into a planning session for the above.
