# Script 07 — Points, ledger, settings and forgiveness

> [All UAT scripts](../UAT_SCRIPTS.md) · [UAT runbook](../UAT.md) · [← Script 06](./06-takeover-requests-review-queue.md) · [Script 08 →](./08-seasons-ceremony-certificates-coupons.md)
>
> **Never paste PINs, passwords, cookies or session tokens into an issue, a comment, or a log.** Record only the page URL, `x-request-id` response header, and a credential-free screenshot. Check [UAT.md §5](../UAT.md#5-known-limitations-do-not-file-as-defects) before filing a defect.


**Who / instance:** Leader plus a member with points activity (use a job
completed in Script 05). Dev or external.  
**Covers:** ledger-as-truth vs cached total, rates/fees/penalties, negative
balances, amnesty/forgiveness, leaderboard visibility, and the destructive
points-off reset.

**Before you start:** you have at least one completed job (with work rows) from
Script 05; leader on `/household` can see **Points settings**.

1. Open the member's profile (`/profile/<member-id>`). Confirm the **points
   total**, the ledger rows, and the per-row notes/sources. Add up the ledger
   after the completions/losses/un-completions: it must agree with the total.
2. On `/household` → **Points settings**, confirm the switches/rates are
   editable only for the leader and explain themselves. Change a rate (e.g.
   assignment fee) and **Save points settings**; reload and confirm it persisted.
   Toggle the leaderboard off, save, and confirm competitive surfaces hide
   (leaderboard/wallboard/points badges) while points stay visible; turn it back
   on.
3. Trigger a **loss**: let open work become past-due (or use a disposable dev
   instance aged a day). On the next tick/Generate now, past-due work becomes
   `lost`; the ledger shows the loss penalty/assignment fee according to
   settings.
4. With **negative balance** enabled, trigger a penalty/loss larger than a
   member's balance and confirm the profile shows a negative total with
   explanatory ledger rows. Turn the parent switch off and confirm the
   sub-options are disabled and restored when re-enabled.
5. **Amnesty / forgiveness** (leader-only; API or leader UI if offered in your
   build): forgive/amnest a negative member's debt. Expected: a forgiveness
   ledger row appears, the total rises by the forgiven amount, the profile
   reports the forgiven total and "covered by"/amnesty text, and a non-leader is
   refused. Turning **full forgiveness** off returns a clear 400-class refusal
   for full forgiveness while partial/amnesty rules still apply per settings.
6. **Points-off destructive reset:** on a disposable test household only, toggle
   **Points enabled** off. The confirmation dialog must warn that the ledger,
   links and totals are deleted; cancel first (nothing changes), then confirm
   once. Expected: points data is cleared, settings survive, and re-enabling
   starts members at 0.

**Expected result**

- Ledger sums match cached totals; rates/fees/penalties apply per settings.
- Leaderboard hiding is coherent; only leaders can change points settings.
- Negative balances, forgiveness and auto-forgiveness behave per the copy.
- Points-off requires confirmation and deletes points data only.

**Report a defect if:** ledger and total disagree, a member/helper can edit
points settings, destructive reset happens without confirmation, or a
forgiveness operation refunds twice or exceeds the debt.

---

**Defect template & checklist:** see [UAT_SCRIPTS.md#defect-capture-checklist](../UAT_SCRIPTS.md#defect-capture-checklist).
