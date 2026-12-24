# UAT Scripts — 10 Tester Walkthroughs

Ten scripted sessions for user-acceptance testing. Each script is self-contained
and lists the persona, setup, steps, expected result, and what to capture when it
fails. Run them in order where possible; scripts 02, 06, 07/08 build on data
created by earlier scripts.

Companion documents:

- `docs/UAT.md` — environments, full scenario pack, defect-report format, known
  limitations. **Report defects in that document's format** and check its §5
  before filing anything.
- `docs/agents/gaps.md` — the live unverified/deferred/known-broken list.

> **Never paste PINs, passwords, cookies or session tokens into an issue, a
> comment, or a log.** Record only the page URL, the `x-request-id` response
> header (DevTools → Network → the failing request → Response Headers), and a
> screenshot without credentials.

---

## Before you start

### Instances

- **Internal dev instance (`AUTH_MODE=dev`)** — seeded demo households. Fast, no
  real sign-up. **Never share this URL or a bypass link publicly:** dev mode
  authenticates whoever holds the signed cookie. Your UAT coordinator supplies
  the URL and access (the hosted preview is behind Vercel team sign-in).
- **External prod-mode instance (Supabase)** — real adult sign-up/passwords and
  real websudo. The coordinator supplies the URL and your accounts. Use this for
  scripts marked **[External only]**.

Local fallback for dev: `docs/UAT.md` §1a (`docker compose up -d postgres`,
`npm run db:migrate`, `npm run seed`, `npm run dev`).

### Dev seed accounts (Brady household)

Any **non-empty** password works in dev mode. Under-13 members use the picture
picker (`/profiles`) and tap the four pictures in order.

| Person | Email / sign-in | Role | Use for |
|---|---|---|---|
| Mike Brady | `mike@brady.bunch` / any password | Parent (leader) | Leader scripts |
| Carol Brady | `carol@brady.bunch` / any password | Parent (leader) | Second leader (owner approvals) |
| Alice Nelson | `alice@brady.bunch` / any password | Helper (adult, non-leader) | Helper scripts |
| Greg Brady | `greg@brady.bunch` / any password | Child (13+) | Older-child scripts |
| Marcia, Peter, Jan | `marcia@` / `peter@` / `jan@brady.bunch` | Child (13+) | Extra members |
| Bobby Brady | Picture picker: **Clover → Butterfly → Soccer → Rocket** | Child (under 13) | Kid PIN scripts |
| Cindy Brady | Picture picker: **Unicorn → Bike → Grin → Star** | Child (under 13) | Second kid PIN |

Other seeded households (all `@domain` emails use the same pattern, any
password): Partridge (`shirley@partridge.family`, helper `reuben@…`, kids
`keith@`, `laurie@`, `danny@`; Tracy PIN **Basketball → Smile → Rainbow →
Clover**, Chris PIN **Kite → Wink → Sparkle → Cat**), Bower
(`angela@bower.boss`, `mona@bower.boss`, `tony@bower.boss`,
`samantha@bower.boss`; Jonathan PIN **Puzzle → Cool → Sun → Dog**), Micelli
(`tony@micelli.boss`, `samantha@micelli.boss`), Modern Family
(`jay@modern.family`, `claire@modern.family`, `phil@modern.family`, …;
Luke PIN **Watermelon → Puzzle → Cool → Sun**). The seed is idempotent; a
coordinator can re-run it to reset the five demo households.

### Seeds you should see on a fresh dev seed

- Five households, each with three slates (a daily rotate slate that already has
  today's list, a Tue/Fri slate, and an all-mode slate), plus rotations.
- A review queue with an approved completion, a pending verify-required
  submission, and a pending + an expired takeover.
- A closed season with frozen results, an open season, and coupons.
- **Sample inbox rows:** one `job_auto_approved` and one `auto_approval_digest`
  per household, with a mix of read and unread rows.
- A Bower ↔ Micelli household link for the combined report.

### Two-window setup

Most scripts need two personas at once. Use one **normal** browser window and
one **private/incognito** window (or two browser profiles). Cookies are per
profile, so this is how you stay signed in as a leader and a kid at the same
time. For the tablet picker, use a third private window (a tablet session is a
separate device cookie).

---

## Script 01 — Leader sign-in, dashboard and household settings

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

## Script 02 — Join codes, adding members, tablet enrolment and picture PINs

**Who / instance:** Leader (normal window), a new account (private window), and a
tablet picker (third private window). Dev or external.  
**Covers:** invite lifecycle, member creation, tablet enrolment, wrong/right
PIN, and **changing a member's PIN revokes that member's existing sessions**.

**Before you start:** Script 01 done; leader signed in.

1. On `/household` → **Join Codes**, click **+ Generate Code**, leave
   "Make this code permanent" unchecked, and click **Generate Code**. Copy the
   code.
2. In a private window, go to `/auth/signin`, switch to **Sign up**, enter a
   unique name and email, a password, and paste the code into **Household code
   (from your parent)**. Submit.
3. **Expected:** the new account joins the leader's household and lands on
   `/jobs` (join codes currently create a `child`-role membership; the leader can
   promote them afterwards with the role toggle on the member card). They appear
   in the leader's **Household Members** list after a reload, and their email is
   hidden from restricted sessions.
4. Back as leader, click **Revoke** on that join code. In a fresh private window,
   try to **Sign up** with the same revoked code. **Expected:** sign-up is
   refused with an error; no new member is added.
5. As leader, open **Tablets, codes & links** → **Enrol this tablet** (leave
   "A shared tablet" selected) → **Create code**. Open the generated
   `/enroll#…` URL in the third private window (or scan the QR). **Expected:**
   "This device is ready." Then open `/profiles`: the household's picture-code
   holders are shown (only this household's members).
6. Tap **Bobby Brady**. Tap a **wrong** four-picture sequence. **Expected:** a
   clear refusal message, PIN cleared, still on the picker.
7. Tap **Bobby Brady** again and enter **Clover → Butterfly → Soccer → Rocket**.
   **Expected:** lands on `/jobs` / the kid's chores.
8. Try a non-enrolled browser window at `/profiles`. **Expected:** "This tablet
   is not set up yet." (a normal adult session is not a picker).
9. As leader on `/household`, click Bobby's name pill under **Add someone** and
   set a **new** four-picture code for him.
10. Return to Bobby's tablet window and refresh / open a protected page.
    **Expected:** the existing kid session is rejected and Bobby must sign in
    again with the new code.

**Expected result**

- Invite codes work once as intended; revoking stops future joins.
- Enrolment is single-use and sets a picker cookie; `/profiles` shows only the
  household's PIN holders.
- Wrong PIN is refused; correct PIN signs in; changing a PIN revokes existing PIN
  sessions.
- A non-picker session cannot use `/profiles`.

**Report a defect if:** a revoked code still works, a kid sees another
household's profiles, a wrong PIN signs in, or an old PIN session keeps working
after the PIN change.

---

## Script 03 — Authoring tasks, slates, tags and reconcile-on-edit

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

## Script 04 — Scheduling and “Generate now”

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

## Script 05 — Chore workflow: reviews, self-approval, pool grab, un-complete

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

## Script 06 — Takeover requests and the review queue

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

## Script 07 — Points, ledger, settings and forgiveness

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

## Script 08 — Seasons, ceremony, certificates and coupons

**Who / instance:** Leader and a member (e.g. Carol or another Brady child) in
private windows. Dev or external.  
**Covers:** live season standings, closed season ceremony, printable
certificate, coupon wallet redeem/void, and awards/coupons settings.

**Before you start:** fresh seed has one closed season with frozen results and
one open season; `awardsEnabled`/`couponsEnabled` on by default in the seed.

1. Open `/seasons`. **Expected:** the open season shows live standings (rank,
   name, tasks completed, net points) and **Past seasons** lists the closed
   seeded season with its champion.
2. Open the closed season from past seasons (`/seasons/<id>/ceremony`).
   **Expected:** the animated podium renders (first/second/third places), the
   Unicorn card if one exists, and the participation list. Replay/resizing should
   not break layout; check a mobile width.
3. From the ceremony or profile, open a **Certificate** link (`/seasons/<id>/
   certificate/<userId>`). **Expected:** a printable server-rendered certificate
   shows the member's name, season/period, net headline and running balance as
   secondary; it prints cleanly (browser print preview).
4. As a leader, open `/household` → **Points settings** and toggle **Awards
   enabled** / **Coupons enabled** off, save, and reload `/seasons`. Expected:
   the seasons page shows "Seasons are off" when points/leaderboard/awards are
   not all on; restore them afterwards.
5. As a **member with a coupon** (seed gives coupons; open your own profile or
   the holder's profile if allowed): confirm **Coupons** lists the label, kind,
   used/unused state and season link. Click **Redeem** on an unused coupon and
   confirm the dialog; expected: coupon becomes used with "Used · by …" and the
   action cannot be repeated.
6. As a **leader**, open another member's profile with an unused coupon and
   click **Void** (confirm dialog). Expected: it is marked used on the holder's
   behalf and records the leader as voider. A non-holder/non-leader cannot
   redeem or void another person's coupon (403-style refusal hidden in UI).

**Expected result**

- Live standings and frozen history read only from the right sources; ceremony
  and certificate render for the closed season.
- Coupons redeem/void once with the actor recorded; disabled features show the
  off state, not an error.
- Leader-only settings gate the surfaces.

**Report a defect if:** a coupon can be redeemed twice, the certificate shows
the open-season data for a closed season or is blank, ceremony crashes on mobile,
or awards appear while disabled.

---

## Script 09 — Notifications: seed inbox, bell, page and transient failure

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

## Script 10 — Restricted sessions, board scope, isolation, reports and ops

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

## Defect capture checklist

For every failure, record:

```
Script: S0x — <short title>
Environment: internal dev preview | external prod-mode
Household / timezone: <e.g. Brady, America/New_York>
Role / session: leader | helper | kid PIN | tablet-adult PIN | sign-up
Steps: 1. … 2. … 3. …
Expected: …
Actual: …
x-request-id: <response header from DevTools → Network>
Screenshot/console: <attach; no PINs, passwords, cookies, emails of real testers>
Severity: blocker | major | minor | cosmetic
```

Reminder of the known limitations in `docs/UAT.md` §5 (tag removal inert, kiosk
UTC rollover, takeovers `Ask to take` has no decision UI except `/reviews`,
untested admin/points/seasons render surfaces, notification retention missing,
per-process rate limiter, load-test 50-rps p99 / 100–200-rps wall, seed has no
`work` rows for un-completing seeded jobs, no external notification channels,
shared-board write refusal). Do not file those as new defects.
