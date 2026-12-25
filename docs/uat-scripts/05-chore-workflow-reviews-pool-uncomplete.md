# Script 05 — Chore workflow: reviews, self-approval, pool grab, un-complete

> [All UAT scripts](../UAT_SCRIPTS.md) · [UAT runbook](../UAT.md) · [← Script 04](./04-scheduling-generate-now.md) · [Script 06 →](./06-takeover-requests-review-queue.md)
>
> **Never paste PINs, passwords, cookies or session tokens into an issue, a comment, or a log.** Record only the page URL, `x-request-id` response header, and a credential-free screenshot. Check [UAT.md §5](../UAT.md#5-known-limitations-do-not-file-as-defects) before filing a defect.


**Who / instance:** Leader, Alice the helper, and a child (Bobby/Greg) in
separate windows. Dev or external.  
**Covers:** verify-required completion lifecycle, Approve / Send Back / Withdraw,
the self-approval refusal, pool claim, and leader-only un-completion.

**Before you start:** fresh seed; leader sees the seeded pending completion in
`/reviews`.

1. As **leader** (or Alice as helper), open `/reviews`, leave **Completions** and
   **pending**. Open a pending verify-required completion: **Approve** it.
   **Expected:** review leaves the pending filter (shows under approved), the
   job is `done`, points are awarded once, and the job history/ledger shows the
   completion.
2. Choose a seeded verify-required task (e.g. **Mow the lawn** or **Clean your
   room**) — or create a new verify-required task — and assign it to a
   **child/helper**. Have that person: open the job → **Start** → **Submit for
   Review**.
3. As Alice (helper, approver), open `/reviews` or the job page and choose **Send
   Back**, adding a short note. **Expected:** job returns to `doing`; the note
   appears in the queue/history. The submitter resubmits.
4. Approve the resubmission as helper or leader. **Expected:** job `done` and
   points paid once; no verification fee is paid twice for one review.
5. **Self-approval refusal:** as leader, submit a verify-required chore that is
   assigned to **yourself**. Open the job page and `/reviews`. **Expected:** on
   the job page you see **Withdraw** (not Approve/Send Back); the review queue
   cannot approve your own submission; attempting a direct API approve returns a
   refusal. Click **Withdraw** — the job returns to `doing`.
6. **Pool grab:** as a child or helper, open `/my-jobs`; find "UAT one-off" (or
   another unassigned chore) under **Open to Grab** and click **Grab It**.
   **Expected:** it becomes assigned to that person and leaves the open pool;
   trying again from a second window is refused ("already been grabbed").
   As leader, try marking an unowned pool job done directly: the server refuses
   and asks you to choose an assignee first.
7. **Un-complete:** as leader, open a job that was **completed through the UI**
   in this script and click **Un-complete**. Confirm the dialog requires a
   reason; choose whether to waive the penalty; submit. **Expected:** job returns
   to `doing` in the next cycle, the ledger reverses the original points per the
   cycle rules, and the history records the reason. A non-leader does not get
   the button (direct API is refused).
8. *Known limitation:* the seed writes no per-job `work` rows, so un-completing
   a seeded `done` job reverses nothing — use a job you completed in this
   script (see `docs/UAT.md` §5).

**Expected result**

- Approval pays exactly once; Send Back returns to doing with the note;
  resubmission can be approved.
- A submitter/approver never approves their own work; Withdraw is offered.
- Pool grab is atomic; second grab loses; leader cannot silently complete an
  unowned job.
- Un-complete is leader-only, requires a reason, and reports the ledger
  reversal.

**Report a defect if:** double payment, self-approval succeeds, a pool job is
claimed twice, or un-complete works without a reason/non-leader.

---

**Defect template & checklist:** see [UAT_SCRIPTS.md#defect-capture-checklist](../UAT_SCRIPTS.md#defect-capture-checklist).
