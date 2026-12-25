# Script 06 — Takeover requests and the review queue

> [All UAT scripts](../UAT_SCRIPTS.md) · [UAT runbook](../UAT.md) · [← Script 05](./05-chore-workflow-reviews-pool-uncomplete.md) · [Script 07 →](./07-points-ledger-settings-forgiveness.md)
>
> **Never paste PINs, passwords, cookies or session tokens into an issue, a comment, or a log.** Record only the page URL, `x-request-id` response header, and a credential-free screenshot. Check [UAT.md §5](../UAT.md#5-known-limitations-do-not-file-as-defects) before filing a defect.


**Who / instance:** Three windows: owner (e.g. Mike or the seeded owner), asker
(helper Alice or a kid in a PIN session), and leader/approver. Dev or external.  
**Covers:** the new **“Ask to take this chore”** button, owner **Release**,
leader Approve/Decline in `/reviews`, asker Withdraw, and expired takeover
display.

**Before you start:** leader signed in; fresh seed includes a pending takeover
and an expired one. Identify a `todo`/`doing` chore assigned to someone else.

1. As a household member who is **not** the assignee, open that chore's page
   (`/jobs/<id>`) on `todo` or `doing` status with no pending takeover.
   **Expected:** **Ask to take this chore** is visible.
2. Click it. **Expected:** a pending takeover is created and the page refreshes;
   the button is replaced by a pending-state message (and the owner sees
   "«Name» would like to take this"). In `/my-jobs` the card shows the quiet
   marker.
3. As the **current owner**, open the same job page. **Expected:** you see
   "«Name» would like to take this" and a **Release** button (never "Approve").
   If you ask again as the asker (e.g. second window), the request is refused
   with the friendly "already a pending takeover request" message because the
   partial unique index allows one pending takeover per job.
4. As the **leader**, open `/reviews` → **Takeovers** → **pending**.
   **Expected:** the request appears; **Approve** and **Reject** are offered
   (decline label is **Decline** for takeovers). Try **Decline** with a note; the
   request ends rejected and the job's owner does not change. Create another
   request and **Approve** it; the job is reassigned per the queue decision.
5. As the **asker** who has a pending request, open `/reviews` or the job page
   and click **Withdraw**. **Expected:** the request is cancelled and disappears
   from pending; the asker's Withdraw button is gone.
6. As the **owner**, use **Release** on a pending request (owner consent) and
   confirm the job immediately reassigns to the asker. (Owners do not use
   `/reviews` to approve; the job page is the owner's path.)
7. In `/reviews`, set status **expired** and kind **Takeovers**. **Expected:**
   the seeded expired row renders with an **Expired** deadline label. Pending
   requests show **Deadline** (not Expired). Expiring a pending request moves it
   to this filter.

**Expected result**

- Ask-to-take is visible only when eligible, posts to the takeover route, and
  refreshes the page.
- Owner sees Release, leader sees Approve/Decline, asker sees Withdraw.
- One pending takeover per job; decision/release updates the job and history.

**Report a defect if:** the button is missing or posts to the wrong route, a
takeover can be approved by the wrong role, "Approve" appears on the owner's
path, or an expired request shows the wrong status/label.

---

**Defect template & checklist:** see [UAT_SCRIPTS.md#defect-capture-checklist](../UAT_SCRIPTS.md#defect-capture-checklist).
