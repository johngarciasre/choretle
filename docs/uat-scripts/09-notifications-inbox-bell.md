# Script 09 — Notifications: seed inbox, bell, page and transient failure

> [All UAT scripts](../UAT_SCRIPTS.md) · [UAT runbook](../UAT.md) · [← Script 08](./08-seasons-ceremony-certificates-coupons.md) · [Script 10 →](./10-restricted-sessions-isolation-reports-ops.md)
>
> **Never paste PINs, passwords, cookies or session tokens into an issue, a comment, or a log.** Record only the page URL, `x-request-id` response header, and a credential-free screenshot. Check [UAT.md §5](../UAT.md#5-known-limitations-do-not-file-as-defects) before filing a defect.


**Who / instance:** Any adult (leader is easiest). Dev or external.  
**Covers:** seeded sample inbox rows, unread badge, **mark read on click in both
the bell and `/notifications`**, **Mark all read**, and the bell’s **stale-badge
retry on a transient failure**.

**Before you start:** fresh seed; leader signed in; DevTools → Network open. On a
fresh Brady seed the leader has at least one unread digest (and the household has
a `job_auto_approved` row).

1. On `/dashboard`, confirm the bell shows an unread count badge (not empty).
2. Open the bell dropdown. Expected: seeded rows such as **Chores auto-approved**
   (digest) and **Chore approved!** (auto-approved) with correct relative times;
   read rows are visually muted, unread rows highlighted. Click **View all**.
3. On `/notifications` (or from the bell), click an **unread** row. **Expected:**
   it becomes read immediately (optimistic), the unread count drops by 1, and the
   browser navigates to the item's `href` (job page or `/dashboard`). Refresh
   `/notifications`: the item stays read.
4. Click another unread row from the **bell** dropdown. Expected: same mark-read
   + navigate behavior; the badge decrements. The bell and the page now behave
   the same way.
5. Back on `/notifications`, click **Mark all read**. Expected: all rows lose the
   unread style and the subtitle says "You're all caught up." after reload.
6. **Stale badge check:** with at least one unread notification showing, open
   DevTools → Network → request blocking (block `/api/notifications*`) or go
   offline, then trigger a reload/poll (navigate to another page so the bell
   refetches). **Expected:** the bell does **not** vanish; it keeps the last
   count and shows the quiet "Couldn't load notifications." retry line (and the
   text inside the open dropdown). Unblock / go online and wait for the next poll
   (up to 60s) or navigate: the error clears and the real count returns.
7. *Poll interval:* leave `/dashboard` open for 60s and confirm the bell refetches
   without a console error. (No automated render test covers the 60s timer yet;
   note the result.)

**Expected result**

- Fresh seed populates the bell and page; both mark items read on click and
  navigate; Mark all read clears unread count.
- A transient fetch failure preserves the stale count with a retry message
  instead of hiding the bell; recovery clears it.

**Report a defect if:** click does not mark read, only the bell or only the page
marks read, the badge disappears on a temporary failure, or the unread count
goes negative.

---

**Defect template & checklist:** see [UAT_SCRIPTS.md#defect-capture-checklist](../UAT_SCRIPTS.md#defect-capture-checklist).
