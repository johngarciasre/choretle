# Reviews

The Reviews page is the household's **review queue**. A review is a *proposed state change awaiting a decision*, and there are two kinds:

- **Completion** — someone submitted a chore (`under_review`) and waits to be paid.
- **Takeover** — someone asked to take a chore from its current owner. Nothing moves until the request is decided.

The queue is for **adult approvers**: a parent or helper signed in with their own account. A kid or tablet PIN session cannot open it ("The review queue is for parents and helpers."), because the queue shows other people's work.

## What you see

- **Kind tabs** — All / Completions / Takeovers.
- **Status filters** — Pending (the default), Approved, Rejected, Cancelled, Expired.
- **A row per review** — job name and a **View Job** link, who asked, when they asked, a kind badge and a status badge. Takeovers also show their deadline; a decided row names the decider and when. A note stored on the review row itself (only legacy hand-made reviews have one) is shown in quotes; a reject note is recorded in the job's history, not on this row.

## Deciding a completion

1. Check the job with **View Job**.
2. Press **Approve** to pay the job and mark it done, or **Reject** to open a note box and send it back to `doing`.
3. A reject note is recorded in the job's history (`review completion rejected …`) — it is part of the audit trail, not a separate comment.

An adult approver who is also the assignee never sees Approve on their own submission. The server refuses self-approval as well; another adult approver decides it. (A leader still has the server's direct-completion path, but this page does not show a button for it.)

## Deciding a takeover

- **Approve** / **Reject** belong to a **leader** (`canAuthor`). A helper may read the queue but cannot approve or reject a takeover.
- The **current owner**'s consent is a **Release** button on the job page — "Alice would like to take this" + **Release**. It is not an approval, and the owner's release works even from a PIN session. A leader who also owns the job may approve from the queue, and the record still names the source `owner`.
- A takeover does not move `assigned_to` while it is pending (O5). If the job is completed or reassigned through the app before anyone decides, the request is cancelled and nothing moves; an approval that no longer matches the job (an out-of-band move) resolves as `expired`.

## Withdrawing your own request

Whoever asked — either kind — sees **Withdraw** while the row is still pending. Withdrawal cancels the request and pays nothing: a completion returns the job to `doing`, and a takeover changes no owner. It is recorded as a withdrawal, not deleted.

## Expiry

A takeover is a question about ownership, so an abandoned one never auto-approves: it **expires** at its deadline (24 hours after it was asked) and appears under the Expired filter. An abandoned completion review still auto-approves at the next scheduler interval (D11); that is the trust default for work that is already done.

## What is deliberately absent

- **Owner reject** — the owner's only lever is releasing their own work; a leader decides rejections.
- **Cooling-off or a leader digest** — a warning about auto-approved work belongs with the notifications work, not this queue.
- **Credit correction** — `done` is terminal; there is no points ledger to reverse an approval.
