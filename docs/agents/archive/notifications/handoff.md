# Notifications — session handoff

Merged to `main` at `5035c0f` (5 Dec 2026); `production` untouched. The plan is archived at
`/home/fezzik/.opencode/plan/archive/notifications-plan.md`, the kickoff beside it. This document
is history: live state is `STATUS.md`, `docs/agents/gaps.md` and `docs/agents/next.md`.

The built scope is **P0–P3**. **P4 (external channels) was deliberately not built** and was closed
out on 6 Dec 2026 rather than started; its sketch (plan §6) is a design seed for a future pass, not
approved phase work.

## Phase map

| Phase | Commit | Scope |
|---|---|---|
| P0 | `1314e16` (merge `d1cb87f`) | Migration `009_notifications.sql` (events + inbox tables, grants, RLS, partial dedupe index), both tables in `RESET_TABLES`, `src/lib/notifications/{types,registry,copy,notify}.ts` and the `job_auto_approved` registry entry. |
| P1 | `ec7c743` (merge `87ebce1`) | One `publishNotification()` call in `markLostJobs()`' post-commit auto-approval loop; `RetirementResult` unchanged. |
| P2 | `9e6615c` (merge `2c113e9`) | `GET`/`POST /api/notifications`, `src/lib/notifications/inbox.ts`, `src/lib/relativeTime.ts`, `NotificationsBell` in `NavBar`, the `/notifications` page, job-page unread count. |
| P3 | `534742d` (merge `d120cd2`) | Tick-end `auto_approval_digest` to leaders, `UnitResult.jobsAutoDone`-driven, dedupe `digest:<localDate>`; retention deferral recorded in `gaps.md`. |
| Demo fixes | `f947974`, `7a6ac8a`, `a38eb34`, `69d854a`, `4ef33c2` | Dev session actually clears on signout; Withdraw (not Send Back) for an assignee-approver; no permanent job-page spinner; 4-worker cap; mark-read `ids` cap. |
| Merge | `5035c0f` | `feat/notifications` → `main` (fast-forward). |

## Decisions worth keeping

- **N1 — single writer.** `publishNotification()` is the only writer; producers publish facts +
  an audience and never know recipients or copy.
- **N2 — system only.** No route can create a notification; `actor_user_id` is NULL for system
  and exists only for a future leader-compose feature.
- **N3 — events and inbox are two tables.** Recipients are materialised at publish time, so
  read/unread is per person and later membership changes never rewrite who got what. This split
  is what makes a future `notification_deliveries` outbox additive.
- **N4 — never throws, never joins a transaction.** Autocommit statements through `getDb()`; a
  failed inbox write must not fail the review/tick/completion that produced it. Producers publish
  after their business transaction commits.
- **N5 — copy renders at read time** from `src/lib/notifications/copy.ts`; payloads are display
  facts only.
- **N6 — notifications are personal.** Every read/write filters `recipient_user_id = auth.userId`;
  `restricted_board_scope` does not widen a notification read; picker sessions get 401.
- **N7 — dedupe keys make retry-safe producers idempotent** via the partial unique
  `(household_id, dedupe_key)` index + `ON CONFLICT DO NOTHING`.

## Verification at merge

- 80 files / 975 tests, green in the pinned `America/Los_Angeles` and in `Asia/Tokyo`.
- `npm run build` clean apart from the three known Turbopack warnings (`gaps.md`).
- Per-phase reviews plus the whole-branch merge review; its findings are in `next.md` §1.

## Seams recorded for later (none blocks merge)

- **P4 external channels are unbuilt.** The plan's sketch: `notification_deliveries` outbox,
  a tick-interval dispatcher, webpush (VAPID + service worker) / chat webhooks / SMS adapters, and
  per-user + household channel preferences. It needs its own design pass.
- **The bell hides itself for up to 60s on a transient fetch error** instead of showing a stale
  count or a quiet retry.
- **`/notifications` never marks an item read on click** — only the bell does. The plan specified
  this, but the two surfaces behave differently and it reads as a bug.
- **`inbox.ts` and `relativeTime.ts` have no direct unit tests.** The route is covered end-to-end;
  those two modules are not.
- **No React render harness.** The bell and page are JSX-reviewed only; the completion-review button
  logic was extracted to `src/lib/reviewCopy.ts` and load states to `src/lib/jobLoadState.ts` so the
  logic is unit-tested, but the React wiring is not.
- **No seeded notifications.** A freshly seeded dev bell is empty until the tick auto-approves
  something; the seed's `pg` branch is already untested, so rows were deliberately not added.
- **Retention/pruning is not implemented.** Events and inbox rows grow without bound; the sweep
  belongs in the tick and must keep both sides in step (`gaps.md`).
