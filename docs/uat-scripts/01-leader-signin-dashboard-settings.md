# Script 01 — Leader sign-in, dashboard and household settings

> [All UAT scripts](../UAT_SCRIPTS.md) · [UAT runbook](../UAT.md) · [Script 02 →](./02-join-codes-members-tablet-pins.md)
>
> **Never paste PINs, passwords, cookies or session tokens into an issue, a comment, or a log.** Record only the page URL, `x-request-id` response header, and a credential-free screenshot. Check [UAT.md §5](../UAT.md#5-known-limitations-do-not-file-as-defects) before filing a defect.


**Who / instance:** Parent/leader (Mike Brady in dev). Dev or external.  
**Covers:** adult sign-in, dashboard, seeded inbox, leader-only settings, the
new **Restricted board scope** control, and its value surviving a reload.

**Before you start:** fresh seed; you are signed out.

1. Open the instance URL. You land on `/auth/signin`.
2. Sign in as the leader. In dev use `mike@brady.bunch` and any password; in
   external use the leader account and real password.
3. Check the header: household name, navigation, and the notification bell at
   the top right.
4. On `/dashboard`, confirm the stats cards, **Active Task Lists** (today's
   generated list), recent completions, and the leader-only quick actions
   (**New Task**, **New Slate**, one-off display, **Generate now**).
5. Click the bell. Confirm seeded notifications are listed with the correct
   read/unread styling, and **View all** opens `/notifications`.
6. Open `/household`. Confirm **Household Settings** shows the name, timezone
   (Brady = `America/New_York`), and week start day. Confirm **Join Codes**,
   **Household Members**, **Points settings**, and **Tablets, codes & links**
   are present.
7. Find **Restricted board scope**. It should read **Own chores only (PIN
   sessions)** on a fresh seed.
8. Change it to **Shared household board (read-only for PIN sessions)**. Wait
   for the save to finish (the control disables while saving, then re-enables).
9. **Reload `/household`.** Confirm the control still reads **Shared household
   board (read-only for PIN sessions)** — it must not snap back to "Own chores
   only". (This is the regression check for the merge-blocking fix.)
10. Change it back to **Own chores only (PIN sessions)**, reload, and confirm it
    persisted.
11. Sign out. Press the browser Back button: you must not see the signed-in
    dashboard (you should be returned to sign-in/redirected).

**Expected result**

- Leader lands on `/dashboard`; all settings load without a spinner stuck or
  console error.
- The bell shows the seeded inbox.
- Board scope saves, survives reload in both directions, and is hidden from
  non-leaders (verify with Alice in Script 03 if you want a second check).
- After sign-out, Back does not expose a signed-in page.

**Report a defect if:** a save fails silently, the scope resets on reload, a
non-leader can see/save the control, or sign-out leaves a working back-button
session. Include the page URL and `x-request-id`.

---

**Defect template & checklist:** see [UAT_SCRIPTS.md#defect-capture-checklist](../UAT_SCRIPTS.md#defect-capture-checklist).
