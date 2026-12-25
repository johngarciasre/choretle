# Script 10 — Restricted sessions, board scope, isolation, reports and ops

> [All UAT scripts](../UAT_SCRIPTS.md) · [UAT runbook](../UAT.md) · [← Script 09](./09-notifications-inbox-bell.md)
>
> **Never paste PINs, passwords, cookies or session tokens into an issue, a comment, or a log.** Record only the page URL, `x-request-id` response header, and a credential-free screenshot. Check [UAT.md §5](../UAT.md#5-known-limitations-do-not-file-as-defects) before filing a defect.


**Who / instance:** Leader (normal), tablet picker + kid (Bobby or Cindy), a
second household account (e.g. Partridge `shirley@partridge.family`), and a
private browser for cross-household checks. Dev or external (websudo external
only).  
**Covers:** restricted PIN reads via **GET /api/jobs** (list and household-wide)
matching the detail route, **restricted board scope** widening reads only, the
tablet-adult restriction, cross-household 404/403, reports/kiosk, `/api/metrics`,
and optional websudo.

**Before you start:** Script 02 enrolled a tablet; leader can switch restricted
board scope; note a job id assigned to someone other than Bobby (use today's
list on `/tasks` / `/jobs/<id>`).

1. **Own scope:** ensure **Restricted board scope** is **Own chores only (PIN
   sessions)** on `/household`. On the tablet as Bobby (PIN), open `/jobs` and
   `/my-jobs`. **Expected:** only Bobby's chores plus unassigned pool chores are
   listed; a peer's job is not shown. Open a peer's job URL directly: you get
   "Job not found" (404), not the job.
2. **Switch to shared:** as leader, change **Restricted board scope** to
   **Shared household board (read-only for PIN sessions)**, save, and **reload**
   to confirm it stuck (repeat of the Script 01 persistence check).
3. On Bobby's tablet, reload `/jobs` / `/my-jobs`. **Expected:** peers' chores
   now appear too (household-wide read widened). Open a peer's job page: it
   renders read-only; try **Start/Done** or complete it. Expected: the server
   refuses; read-only widening must never let a restricted session change another
   person's chore. `/api/jobs?listId=<id>` and `/api/jobs` should return the same
   widened/hidden set as the job detail gate.
4. **Switch back:** leader sets **Own chores only**, save, reload; Bobby reloads
   and peers' chores disappear again.
5. **Tablet-adult restriction:** as leader, set a picture code for a **parent**
   (e.g. Carol) on `/household`, sign in as that parent via the picker. Expected:
   a `tablet_adult` PIN session is restricted just like a kid session (cannot
   author, cannot open `/reviews`, sees own + pool only) even though the member's
   role is parent.
6. **Picker boundary:** `/profiles` in a non-enrolled browser is refused; a
   picker only lists its own household's PIN holders. From the kid session, try
   `/household`/`/reviews`/`/tasks/new`: authoring/review surfaces are hidden or
   refused.
7. **Cross-household isolation:** sign in as a Partridge adult
   (`shirley@partridge.family`) and request a Brady job/list/member id (e.g. the
   job URL from step 1, `/api/jobs/<brady-job-id>`, `/profile/<brady-user-id>`).
   **Expected:** 404/403 with no Brady data in the response; point updates must
   never cross households. Switch back to Brady and confirm you see Brady data.
8. **Reports and combined report:** on `/reports` check **Daily**, **Done**,
   **Tasks**, **Completion Rate**, **Members**, **Wallboard** tabs render for the
   leader; as a non-leader, confirm the completion-rate/leaderboard surfaces are
   gated as intended. Check the Bower ↔ Micelli combined report works only for
   that active two-sided link. Check the kiosk wallboard/leaderboard renders; note
   the documented UTC-rollover limitation (do not file it as a defect).
9. **Ops sanity:** `GET /api/metrics` returns Prometheus text including
   `choretle_process_*` (public endpoint). Send a failing request and confirm the
   NDJSON log line includes `message`, `level`, `timestamp`, `service`/`env`,
   `x-request-id`, with no user/household/resource ids (coordinator picks the log
   surface). `/admin/requests` sign-in works only when superadmin env is set.
10. **Websudo [External only]:** with a real Supabase adult session, elevate
    with the adult password; `GET /api/auth/websudo` reports elevated; sign out of
    websudo clears it; wrong password is refused; repeated wrong attempts are
    rate-limited. (Dev preview has no Supabase session, so websudo is not
    testable there.)

**Expected result**

- Restricted sessions are confined to own + pool on `own` scope; `household`
  scope widens reads to peers' chores **read-only**; switching back narrows again.
- Tablet-adult is restricted regardless of role.
- Cross-household requests see nothing; reports/kiosk/metrics behave per copy.
- Websudo (external) elevates and clears correctly.

**Report a defect if:** a restricted session reads or changes another member's
chore in `own` scope, shared scope allows a write, setting resets on reload, a
tablet-adult can author or approve, any cross-household data leaks, or websudo
accepts a wrong password/does not clear.

---

**Defect template & checklist:** see [UAT_SCRIPTS.md#defect-capture-checklist](../UAT_SCRIPTS.md#defect-capture-checklist).
