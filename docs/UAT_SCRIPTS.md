# UAT Scripts — 10 Tester Walkthroughs

Ten standalone scripted sessions for user-acceptance testing, one file per script under
[`docs/uat-scripts/`](uat-scripts/). Run them in order where possible; scripts 02, 06,
07, and 08 build on data created by earlier scripts.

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

## Scripts

| # | Script |
|---|---|
| 01 | [Leader sign-in, dashboard and household settings](uat-scripts/01-leader-signin-dashboard-settings.md) |
| 02 | [Join codes, adding members, tablet enrolment and picture PINs](uat-scripts/02-join-codes-members-tablet-pins.md) |
| 03 | [Authoring tasks, slates, tags and reconcile-on-edit](uat-scripts/03-authoring-tasks-slates-tags.md) |
| 04 | [Scheduling and “Generate now”](uat-scripts/04-scheduling-generate-now.md) |
| 05 | [Chore workflow: reviews, self-approval, pool grab, un-complete](uat-scripts/05-chore-workflow-reviews-pool-uncomplete.md) |
| 06 | [Takeover requests and the review queue](uat-scripts/06-takeover-requests-review-queue.md) |
| 07 | [Points, ledger, settings and forgiveness](uat-scripts/07-points-ledger-settings-forgiveness.md) |
| 08 | [Seasons, ceremony, certificates and coupons](uat-scripts/08-seasons-ceremony-certificates-coupons.md) |
| 09 | [Notifications: seed inbox, bell, page and transient failure](uat-scripts/09-notifications-inbox-bell.md) |
| 10 | [Restricted sessions, board scope, isolation, reports and ops](uat-scripts/10-restricted-sessions-isolation-reports-ops.md) |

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
