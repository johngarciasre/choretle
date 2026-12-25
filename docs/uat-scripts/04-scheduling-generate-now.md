# Script 04 — Scheduling and “Generate now”

> [All UAT scripts](../UAT_SCRIPTS.md) · [UAT runbook](../UAT.md) · [← Script 03](./03-authoring-tasks-slates-tags.md) · [Script 05 →](./05-chore-workflow-reviews-pool-uncomplete.md)
>
> **Never paste PINs, passwords, cookies or session tokens into an issue, a comment, or a log.** Record only the page URL, `x-request-id` response header, and a credential-free screenshot. Check [UAT.md §5](../UAT.md#5-known-limitations-do-not-file-as-defects) before filing a defect.


**Who / instance:** Parent/leader on the seeded household. Dev or external.  
**Covers:** on-demand tick, generated lists, idempotency, no top-up of deleted
work, and the **`takeoversExpired`** count in the Generate-now line.

**Before you start:** fresh seed (so today's list exists and the Tue/Fri and
all-mode slates have no list yet). Leader signed in.

1. On `/dashboard`, note the active lists and job count. Click **Generate now**.
2. **Expected:** a result line begins with `<n> chores created` and includes
   `retired`, `auto-approved` and `takeovers expired` only when their count is
   positive. The page reloads after a short moment.
3. Confirm the all-mode slate's jobs were created for the cast members (on
   Mon/Wed/Fri; on Thu/Sat/Sun neither `Bins & yard` [Tue/Fri] nor `Everyone's
   own room` [Mon/Wed/Fri] is due until edited to today in step 6, so `0 chores
   created` is expected), and confirm the existing daily list was **not**
   duplicated or topped up.
4. Click **Generate now** again immediately. **Expected:** `0 chores created`
   (or no new jobs) and the job count does not change — the run is idempotent.
5. Delete one chore that is still open (`todo`) from today's list. Press
   **Generate now** again. **Expected:** the deleted chore does **not** come
   back (the tick never tops up an existing list).
6. Check a scheduled-only slate: if today is Tuesday or Friday, confirm the
   Tue/Fri slate generated its jobs. On any other day, edit that slate's schedule
   to include today, save it (reconcile generates today's list), then change it
   back — note the result.
7. **Takeover expiry reporting:** go to `/reviews`, filter **Takeovers** and
   **Expired**; confirm the seeded expired takeover renders. The seed's pending
   takeover expires 24 hours after seeding. On a disposable dev database whose
   clock/row is past the deadline (your coordinator can age it), press
   **Generate now** and confirm the line includes **`1 takeover expired`**; the
   row moves to expired in the queue. With no expired pending rows the phrase is
   correctly omitted.
8. *Ops/external only:* if `SCHEDULER_TOKEN` is configured, `POST
   /api/internal/tick` with header `x-scheduler-token` runs the same tick; a
   missing/wrong token is refused. Do not run this against a shared instance
   without coordinating.

**Expected result**

- Generate now creates the missing lists and reports accurate counts.
- Second run creates nothing; deleted work stays deleted.
- Expired takeovers are counted when present and omitted when zero.

**Report a defect if:** duplicate jobs appear on a second run, a deleted chore
reappears, the message shows a nonzero count that does not match reality, or the
server returns 5xx.

---

**Defect template & checklist:** see [UAT_SCRIPTS.md#defect-capture-checklist](../UAT_SCRIPTS.md#defect-capture-checklist).
