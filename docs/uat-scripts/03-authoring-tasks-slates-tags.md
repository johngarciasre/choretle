# Script 03 — Authoring tasks, slates, tags and reconcile-on-edit

> [All UAT scripts](../UAT_SCRIPTS.md) · [UAT runbook](../UAT.md) · [← Script 02](./02-join-codes-members-tablet-pins.md) · [Script 04 →](./04-scheduling-generate-now.md)
>
> **Never paste PINs, passwords, cookies or session tokens into an issue, a comment, or a log.** Record only the page URL, `x-request-id` response header, and a credential-free screenshot. Check [UAT.md §5](../UAT.md#5-known-limitations-do-not-file-as-defects) before filing a defect.


**Who / instance:** Leader, plus helper Alice (`alice@brady.bunch`) in a private
window. Dev or external.  
**Covers:** task creation incl. points variants, tags, slate creation, rotation
cast, reconcile-on-edit, one-off chores, helper read-only authoring.

**Before you start:** leader signed in; note today's active list and job count.

1. Go to `/tasks/new`. Create three tasks:
   - "UAT blank points" with points field **empty**;
   - "UAT zero points" with points `0`;
   - "UAT decimal points" with points e.g. `2.5`.
   Submit each and confirm they appear on `/tasks`; open one and confirm the
   stored price is right (blank is **not** the same as 0; decimal is preserved).
2. On `/household` → **Tags** → **Add Tag**, create "UAT tag". Confirm it
   appears with a task count. Edit its name/colour once, then delete it (or keep
   it for step 5).
3. Go to `/slates`. Click the floating **+** / **Create New Slate**. Name it
   "UAT Daily", choose a weekly schedule that includes **today** (today's
   weekday), pick a rotation mode, choose at least one cast member, and add at
   least two tasks (use your UAT tasks plus a seeded one). Save with **Save Slate
   Configuration**.
4. **Expected:** a success message such as "Saved and applied now…" (wording
   may mention added/updated/removed counts) and today's list now contains the
   slate's jobs. Open the list's **View Jobs** / `/my-jobs` as the assignee and
   confirm the chores exist.
5. Edit the same slate: add a third task, save; then remove that task and save.
   **Expected:** each save reports reconcile counts for today's list and today's
   jobs reflect the change immediately. Chores somebody has already started are
   left alone.
6. Known-limitation check (do **not** file as a new defect): put a tag on the
   slate and a tag-matched task in it; remove the tag from the slate and save.
   Tag-matched tasks stay in the slate — this is documented in `docs/UAT.md` §5.
7. Back on `/dashboard`, open the one-off chore form and create "UAT one-off"
   assigned to **Anyone — open to grab**, with a due date of today. Confirm it
   appears in the open pool (`/my-jobs` → **Open to Grab**) for household
   members.
8. In the private window, sign in as Alice (helper). **Expected:** Alice can
   read tasks/slates/jobs, but has no authoring actions — no **New Task** / no
   **Generate now** / cannot save household settings. If you use DevTools to
   replay an authoring request (create task, save slate, PUT household), the
   server refuses with a 403-style error.

**Expected result**

- Tasks, tags, slates, cast and one-off chores create and edit cleanly.
- Points blank vs 0 vs decimal are distinct.
- Saving a slate reconciles today's list in the same request and reports what
  changed.
- Helper can read, cannot author.

**Report a defect if:** reconcile fails silently or leaves stale jobs, a helper
can author through the UI or API, or points values are coerced incorrectly.

---

**Defect template & checklist:** see [UAT_SCRIPTS.md#defect-capture-checklist](../UAT_SCRIPTS.md#defect-capture-checklist).
