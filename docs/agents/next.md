# Next work, in priority order

Planning notes. `STATUS.md` says where things stand; this file says what to do next and where the
seams already are.

## 1. Auto-approval digest — absorbed by the notifications plan

**This section is no longer standalone work.** The notifications plan
(`/home/fezzik/.opencode/plan/notifications-plan.md`) owns it as **P3**, and answers the channel
question: the **in-app inbox** now, external delivery later (P4, its own design pass). The audience
resolves to **leaders** for now.

The delivery mechanism it rides on:

- `markLostJobs()` in `src/lib/retirement.ts` auto-approves through `completeJob()` and writes a
  `job_history` row with `action = 'auto_approved'` and a reason that names the cause.
- `run_units` / `scheduler_runs` already carry `jobs_auto_done` per household per day, so the count
  exists without querying.
- The bus is P0's `src/lib/notifications/notify.ts` → `publishNotification()`; the digest is one
  publish call at tick end, deduped per local date.

### Notifications follow-ups (P0–P3 shipped on `feat/notifications`)

Open when the human merge happens; none blocks the merge. The reasons are in `gaps.md`.

- **P4 is a separate design pass, not started.** `notification_deliveries` outbox, webpush/chat
  adapters, and per-user channel preferences. The event/inbox split exists to make that additive.
- **Later producers are one call each, none promised:** review decided, chore assigned, chore lost,
  takeover requested, un-completion, points forgiveness. Each needs a publish call + a test; the bus
  does not change.
- **No sample notifications in the seed.** The dev bell is empty until real work runs; the seed
  script's `pg` branch is already untested, so adding rows there was deliberately skipped.
- **The UI has no render test.** The bell and `/notifications` page are JSX-reviewed only, same as
  the points UI (see `gaps.md`).

### Carried out of the merge review (6 Dec 2026)

Found reviewing `feat/notifications` before the merge to `main`. None blocked it; the first is the
one most likely to bite a user.

- **The bell hides itself for up to 60s on a transient fetch error** (`NotificationsBell`). A blip
  makes the whole bell vanish rather than showing a stale count or a quiet retry. Worth a retry and
  a "couldn't load" affordance instead of disappearing.
- **`/notifications` never marks an item read on click** — only the bell does. This is what the plan
  specified, but the two surfaces behave differently and it reads as a bug.
- **`notifications/inbox.ts` and `relativeTime.ts` have no direct tests.** The route is covered
  end-to-end; these two modules are not.
- **The page/JSX side still has no render test** (see above). The `under_review` button logic was
  extracted to `completionReviewActions()` in `src/lib/reviewCopy.ts` so it *is* testable, and the job
  page's load states live in `src/lib/jobLoadState.ts` for the same reason — but the React wiring
  between those and the DOM is review-by-reading. A component-test harness is the real fix and has
  not been built.
- **`git log` note:** the four demo-session commits were rebased after their first review, so the
  earlier `.reviews/` report for `feat/notifications` describes a superseded version of the
  review-button fix (it recommended Send Back; §6 makes Withdraw correct). Read the code, not that
  report.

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

## 4. Review queue follow-ups (after P5)

The queue is now real; these are the seams left open, detailed in `gaps.md`:

- **No UI calls `POST /api/jobs/[jobId]/takeover`.** The endpoint exists and is tested; a person still cannot ask to take a chore from a screen. That is the first thing to add if takeovers are meant to be used.
- **The helper decision label is `decision_role`.** The role label now carries `leader | helper |
  owner | requester | system`; `decision_source` is the decider's user id. Do not read one as the other.
- **`reviews.approved_by` is always NULL** on `applyReview` approvals; the decider is `reviewer_id`. Decide whether to drop the column or backfill it before anyone reads it.
- **`reviewed_at` is verify-only.** If approval of any submitted job should stamp it, change `completeJob()`, not the review writer.
- **`takeoversExpired` has no surface.** It rides the tick result but no page shows it; a Generate-now line or a leader digest is the natural first reader.
- **Open policy questions** (plan §15): cooling-off/digest for auto-approvals, a household takeover-decider setting, owner reject, an owner release a leader disagrees with, and credit correction. None is promised by the current copy.

## 5. Points economy follow-ups (after P5)

P5 leaves these open; the reasons are in `gaps.md`:

- **Surface transaction links in the profile/activity UI.** `previous_transaction_id` and
  `points_ledger_links` are written and backfilled, but the UI lists ledger rows, not causality.
  Show "reversed", "covered by amnesty", and the debit a forgiveness offset.
- **Decide and implement a verification-fee cap.** Per-review fees are uncapped today; loop farming
  is monitored only by the deferred weekly report. Use that report as evidence before choosing a
  rate or cap.
- **Keep the seed's `pg` branch exercised.** It now seeds the ledger, settings, snapshots and
  provenance, but only the PGlite path has ever run.
- **Archive the plan and handoff once merged.** `/home/fezzik/.opencode/plan/points-economy-plan.md`
  is still live; move it to `plan/archive/` and add the phase map to `docs/agents/archive/` after
  the merge, not before.
- **Awards/notifications/certificates stay deferred.** The stub at
  `/home/fezzik/.opencode/plan/points-awards-notifications-stub.md` owns period net vs running
  balance, coupon eligibility, certificate format, ties and notification channel.

## 6. Seasons & awards follow-ups (P0–P4 shipped on `feat/seasons-awards`)

P5 (seed + docs + archive) is the only phase left in `/home/fezzik/.opencode/plan/seasons-awards-plan.md`.
Open items found while building P0–P4:

- **The household settings UI for the four new fields is missing.** Plan §5 bullet 5 asks for season
  length and the awards/unicorn/coupons toggles in the points settings section. P0 shipped the API
  (`src/app/api/household/[householdId]/points-settings/route.ts:40-89` accepts
  `awardsEnabled`, `unicornEnabled`, `couponsEnabled`, `seasonLengthWeeks`), but
  `src/components/PointsSettingsSection.tsx` (`:33-53`) and `src/lib/points/settingsForm.ts`
  (`:12-48,86-127`) omit all four, and `src/lib/points/display.ts:113-193` has no copy. No phase owns
  this: P4's line is certificates + wallet + redemption. Decide whether it folds into P5 or a
  follow-up UI session.
- **The certificate gate is the ceremony gate** (`showCompetitive` + `awardsEnabled`). The plan's S8
  names standings, the ceremony and the podium, not the certificate; gating it with them is the
  narrow reading used here. Revisit only if a member should see their own certificate while
  competitive surfaces are off.
- **No demo season rows in the seed.** `/seasons` and the ceremony are empty on a seeded demo
  household until P5 adds a finished season per household (plan §7 P5).
- **The UI has no render test** (see `gaps.md`); the wallet, redirect and certificate links are
  JSX-reviewed, while the certificate HTML is asserted by the route test.

## Out of scope for this codebase, deliberately

Teams, swap meet integration, slate deletion/archival, foreign keys. They each need their own design
pass; do not fold them into a planning session for the above.

Notifications are **not** in this list any more: the notifications plan owns the in-app inbox
(P0–P3) and defers external channels to its own P4 design pass. Do not start P4 from a planning
session for anything above.
