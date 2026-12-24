# Choretle vs. the Chore-Tracker Market — Relevance, Position, Gaps, Priority

*Response to `docs/NEMOREPORT.md` (external market survey, Nov 2026).*

---

## Bottom line up front

**The report is a good map of a market Choretle is not currently shaped to enter, and a poor map of the one it is shaped to win.**

Three things follow from reading it against the code:

1. **The report surveys consumer allowance apps sold through the App Store. Choretle is a self-hostable, multi-tenant web app.** Every item in its GTM section — ASO as 70% of installs, influencer CAC of $35–60, the 15/30% IAP cut, the $0.50–$5/user COPPA consent vendor — assumes a store-distributed mobile product Choretle does not have. That is not a defect in the report; it is the single most important input to the decision you have to make.

2. **Choretle already wins the report's own feature comparison, and the report does not notice.** All eight direct competitors are shallower on *assignment mechanics* than Choretle. None of them has rotation scheduling, slate templates, an approval gate before points are awarded, photo proof, or configurable multi-member workflow. The report's feature matrix doesn't measure those things because it is optimized for "what does the App Store listing say," not "how deep is the engine."

3. **The one gap the report is unambiguously right about is the cheapest to close and the most expensive to ignore: there is no notification system in Choretle at all.** The report's best-evidenced claim is that "stop nagging / reduce conflict" is the top pain point. A chore app that cannot remind anyone cannot reduce nagging. `grep` for `Notification|serviceWorker|showNotification` across `src/` returns nothing.

**The priority order that follows is not the report's MVP order.** The report puts shared calendar and allowance jars in the MVP. For Choretle those are expensive parity features in categories owned by Cozi and Greenlight. Choretle's cheapest path to revenue is *positioning plus billing plus reminders*, not calendar parity.

---

## 1. How to read the report

### What to trust

| Claim | Why it holds |
|---|---|
| The category is fragmented; no one owns "Family OS" | Consistent across all three market-sizing sources and the feature matrix. Cozi has calendar+AI and no chores; Homey has chores+bank and no calendar; Greenlight has card+chores and no calendar. |
| "Nagging" is the #1 stated pain | Reinforced by three independent sources in §3.2 (ASR cognitive-labor study, Pew chore-equity data, T. Rowe Price allowance friction). |
| Chore apps have a retention problem (Day-30 ~12%) | Matches the structural read: chores are a low-intrinsic-motivation task, and every competitor is parent-facing. |
| Multi-household / blended families are unserved | Strong, and directly relevant — Choretle already has a household tenant model. |
| Compliance is real and non-trivial for under-13 | COPPA VPC, data minimisation, parental deletion rights. Choretle collects children's photos of completed work, so this is not hypothetical. |

### What to discount

| Claim | Why to discount it |
|---|---|
| Market size figures ($1.12B / $1.40B / $0.94B) | Three mutually incompatible definitions cited side by side. Directionally fine ("growing, ~13% CAGR"), arithmetically useless for planning. |
| WTP of $4.99–$7.99/mo | The report says plainly it is **inferred, not measured** (§4.2). Every anchor it uses is a competitor's list price, which tells you what incumbents *ask*, not what the market clears at. |
| CAC $35–60, LTV $108, 3–5% free→paid | Labelled "design inferences, require validation." Treat as null until measured. |
| AI as the headline differentiator | Cozi Max has shipped AI since 2024 and the report offers no evidence it moved retention. AI is a marketing story here, not a demonstrated moat. |
| Debit card as table stakes | §8.1 lists BaaS partner risk as low-likelihood/high-impact and recommends "start without card." Agree — and note that the report's own WTP ceiling ($7.99) barely covers card economics. |

### What it omits entirely

- **Open source / self-hosted as a distribution channel.** The report's channel table has seven entries; none is "free tier hosted by the user." For a project that already ships `docker-compose.yml` and `deploy/helm/choretle/`, that is a zero-CAC channel into the exact demographic that runs Home Assistant and self-hosts Nextcloud — technically confident parents, high willingness to pay for a *hosted* version, and a natural wedge into the report's "Primary Caregiver, dual-income" segment.
- **Kiosk / shared-tablet mode.** The report never considers a wall-mounted family display, yet Choretle ships `/profiles` (picture-PIN picker), `/api/kiosk/leaderboard`, `/api/kiosk/wallboard`, and a 5-minute idle guard. This is a real product difference from every app in the matrix, and it maps directly onto the "make the invisible visible" job (J1).
- **B2B2C via self-hosting institutions.** Schools, youth groups, and foster/group homes run chores at scale and cannot use a consumer app with a $4.99 family plan.

---

## 2. Where Choretle actually stands

Scored against the report's own dimensions, with the code as evidence. "Depth" means the feature exists with real workflow, not a checkbox.

| Report dimension | Choretle | Depth | Evidence |
|---|---|---|---|
| Recurring chore engine | Yes | **Deep** | `slates` → `lists` → `jobs` pipeline; `src/lib/slateAutoGen.ts`, `src/lib/schedule.ts`; frequency/interval metadata per slate |
| Assignment / rotation | Yes | **Deep — no competitor has this** | `rotations`, `slate_tasks`, drag-and-drop `RotationBoard.tsx` / `AssignmentCard.tsx`, `src/lib/rotation.ts` |
| Subtasks | Yes | Deep | `subtasks`, `job_subtasks`, `src/lib/jobStatus.ts`; points must sum to parent |
| Workflow enforcement | Yes | Deep | `todo → doing → done` transitions validated server-side; `job_history` audit trail |
| Photo verification | Yes | Deep | `photos` table, `PhotoUploadModal.tsx`, `PhotoCarousel.tsx`, `/api/photos` |
| Parental approval gate | Yes | Deep | `reviews` + `/api/reviews/[reviewId]`; completions and takeover requests in one queue; a completion is decided by an adult parent/helper and never by the assignee (self-approval is refused); a leader decides takeovers, though the current owner may release a takeover of their own job; points are awarded on approval, not completion |
| Points + leaderboard | Yes | Deep | `memberships.points_total` (per household), `Leaderboard.tsx`, `/api/dashboard` |
| Medals / streaks | Yes | Medium | `/api/medals` (6 achievement types computed from `jobs`), `src/lib/streak.ts` |
| Reports | Yes | Medium | 5 types in `/api/reports`; date-range + per-task completion rates |
| Multi-household | Yes | Medium (read-side) | `households`, `memberships`, `household_links` — aggregates only, two-sided, revocable |
| Tenancy isolation | Yes | **Deep** | Postgres RLS, `db/migrations/002_rls.sql`, `src/lib/with-tenant.ts`, `src/db/tenant.ts` |
| Kid sign-in | Yes | **Deep** | Emoji PIN, profile picker, QR device enrolment (`/enroll`, `device_enrollments`) |
| Shared tablet / kiosk | Yes | Medium | `/profiles`, IdleGuard, kiosk leaderboard + wallboard |
| Self-hosting | Yes | **Deep** | `docker-compose.yml`, `Dockerfile`, `deploy/helm/choretle/`, migrations as init step |
| **Notifications / reminders** | **No** | — | Nothing anywhere in `src/` |
| **Shared calendar** | **No** | — | No calendar view at all; slates schedule work but nothing renders as a month/week grid |
| **Meal planning / groceries** | **No** | — | — |
| **Allowance / money** | **No** | — | Points only, no currency, no jars, no payout |
| **AI anything** | **No** | — | No model calls, no inference |
| **Subscription billing** | **No** | — | No Stripe/billing dependency in `package.json`; nothing to charge with |
| **Legal / consent surface** | **No** | — | No privacy policy, terms, or parental-consent record |
| **Mobile app or PWA** | **No** | — | No manifest, no service worker; web-only |
| **Teen-appropriate UX** | Partial | Shallow | Kid-facing Kanban (`/my-jobs`) exists, but it's tablet-shaped, not phone-shaped |

**Net read:** Choretle is the deepest *chore engine* in the report's comparison set by a wide margin, and it is missing the four things required to *sell* that engine: a way to take money, a way to reach a user unprompted, a legal surface, and a device story.

---

## 3. Relevance: what the report implies for Choretle specifically

### 3.1 It validates the architecture you already paid for

The report's #4 critical gap is compliance complexity. Choretle's answers are already structural, not bolted on:

- Children under 13 have **no email and no Supabase identity** — a display name and an emoji PIN. That is data minimisation by construction, which is exactly what COPPA §"Data Minimization" asks for.
- Isolation is enforced in the database (RLS), so "one household never sees another" is a testable property (`src/__tests__/integration/rls.test.ts`, `multitenancy.test.ts`), not a code-review promise. That is the substrate for the report's per-tenant export/delete obligations.
- Cross-household sharing is aggregates-only and two-sided. The report's §3.2 concern about blended families double-dipping on allowance has no equivalent risk here because nothing monetary crosses the boundary.

Do not undo any of that to move faster. It is the expensive part of the moat and it is already built.

### 3.2 It identifies the two features that would change Choretle's category position

Only two report gaps are both *high-value* and *cheap given the existing schema*:

1. **Reminders.** `jobs` has due dates, `lists` has intervals, `device_enrollments` exists. Everything needed to know *who to remind about what, when* is already in the database. What's missing is a delivery channel.
2. **Allowance as bookkeeping.** The report's WTP floor ($4.99) is set by products that move real money. The cheap version of that value — parents define a points-to-dollars rate, Choretle tracks earned-but-unpaid allowance, parents settle out-of-band — needs one column and one view. No BaaS, no card, no interchange, no money-transmitter exposure.

Everything else in the report's MVP list is either already built (chore engine, photo verification, dashboard) or expensive parity (calendar, meal planning, AI).

### 3.3 It says plainly that the positioning decision is upstream of all feature work

§8.2 Week 3–4: *"Landing Page + Waitlist — three positioning variants (Chore-First / Calendar-First / Money-Skills-First)."* That experiment needs no product at all, and its outcome determines whether the P1 line item is a calendar or a ledger or a reminder engine. This is the correct first move and it is the one item on the list that costs days, not months.

---

## 4. Gap analysis

Each gap: what exists, what's missing, what closing it actually costs.

### Tier 0 — Cannot sell without these (weeks, not months)

| Gap | Missing | Cost | Notes |
|---|---|---|---|
| **Subscription billing** | Everything. No Stripe, no plan model, no entitlement check, no webhook handler. | ~1–2 wks | Schema is the real work: `plans`, `subscriptions`, entitlement middleware. Stripe Checkout + one webhook route; don't build a billing engine. |
| **Legal / consent surface** | No privacy policy, terms, or recorded parental consent. | ~3–5 days + legal review | Under-13 accounts need a consent record tied to the adult who created them. The data model already has the right shape (`memberships`, `invites`) — add `consent_at`/`consent_by` on the child identity row. |
| **Marketing surface** | No landing page, no pricing page, no waitlist. | ~2–3 days | The report's own Week 3–4 experiment. Blocking nothing else. |
| **Production auth unverified** | README states Supabase-mode sign-in has never run against a live project. | ~1 day | A one-time smoke test. Until it passes, "production mode" is a claim, not a fact. |

### Tier 1 — Determines whether the product gets used (weeks)

| Gap | Missing | Cost | Notes |
|---|---|---|---|
| **Notifications** | All of it. | ~1–2 wks | Web Push + service worker, or email for the parent side. Must be PWA-installable to be reliable on iOS. This is the report's J2 "stop nagging" job — the highest-value gap on this page. |
| **PWA + mobile layouts** | No manifest, no service worker, layouts are desktop/tablet-first. | ~2 wks | Also the only credible answer to the report's 70%-ASO point without shipping to the stores. Install-to-home-screen is the poor man's app. |
| **Teen-shaped UX** | Kid view exists but assumes a shared tablet. | ~2–3 wks | The report calls teen churn "high likelihood." A 14-year-old will not walk to a wall tablet. This is where the leaderboard/medals investment either pays off or doesn't. |

### Tier 2 — Parity with the report's matrix (months)

| Gap | Missing | Cost | Notes |
|---|---|---|---|
| **Calendar view** | Month/week grid of generated lists and jobs. Data is all there (`lists`, `jobs`, `slates`). | ~2 wks for read-only; more for Cozi-parity search/reminders | Competing head-on with Cozi here is the report's most expensive suggestion. A read-only "what's coming this week" view probably captures most of the value. |
| **Allowance / jars** | Points-to-currency rate, earned/settled ledger, child-facing balance. | ~2–3 wks (bookkeeping) vs. ~months (card) | Do the bookkeeping version. Explicitly decline the card version for now. |
| **Household write-side sync** | Links share aggregates only; the report wants a unified ledger across two homes. | ~1–2 months | Only worth it once you know multi-household households are a real segment — the report guesses 5M US households but offers no evidence Choretle can reach them. |

### Tier 3 — Differentiators the report overweights (don't schedule yet)

| Gap | Why to wait |
|---|---|
| **AI concierge** (photo→chore breakdown, load-balancing optimizer) | The report labels all AI hypotheses as unvalidated design inferences. Cozi has shipped AI for two years with no disclosed retention effect. One narrow demo (photo→chore list) is marketing bait; a platform bet is speculation. |
| **Debit card / BaaS** | Money transmission, partner risk, and economics that a $7.99 ceiling doesn't cover. The report itself recommends starting without it. |
| **Meal planning / groceries** | A separate product. Buying Cozi parity in calendar+meals is the most expensive possible response to "Cozi exists." |
| **Custody calendar / ICS import** | Requires knowing the blended-family segment is reachable. Nothing in the current product reaches them. |
| **Smart home integration** | Novelty, press-friendly, retention-neutral at best. |
| **COPPA Safe Harbor certification** | $3k–$10k/yr for a company with zero revenue. Structural minimisation gets you most of the risk reduction for free; certify if you grow into it. |

### Non-gaps — report claims that don't apply

- **App Store IAP 30% cut.** Not distributed through stores. Free margin advantage over every competitor in the matrix, and a reason to stay web-first longer than the report implies.
- **Kids Category restrictions** (no third-party analytics, parental gate on external links). Choretle has no analytics SDKs, so it starts compliant.
- **"Free tier limits" A/B testing** (3 users vs 5 vs unlimited). Households are the unit, not seats — a per-user free tier is the wrong shape for this data model.

---

## 5. Priority list for market success

Ordered by *market impact per week of work*. The right-hand column is what to do about the report's recommendation when it disagrees.

| # | Priority | Why it ranks here | Report's rank |
|---|---|---|---|
| **1** | **Pick a positioning, in writing** — chore-depth / kiosk / self-hosted vs. calendar / money / AI | Every subsequent decision (calendar? ledger? AI?) depends on it. Costs days. The report treats this as a Week 3–4 experiment; it should be Week 0 for a project that already has a product. | Week 3–4, after interviews |
| **2** | **Billing + entitlement** | Nothing monetises without it. Largest revenue-per-week item on the list. | Not addressed (assumed store IAP) |
| **3** | **Reminders** | Serves the report's best-evidenced pain (J2) and Choretle's biggest functional hole. Data model already supports it. A chore engine that never prompts is a report generator, not a habit product. | MVP #1 "smart notifications" — agreed |
| **4** | **PWA + mobile layout** | Unlocks reminders on iOS, replaces App Store distribution, and makes the teen segment addressable. | Implicit in ASO/mobile assumption |
| **5** | **Landing page + waitlist + pricing page** | Validates WTP cheaply; the report's WTP numbers are explicitly guesses. Cheaper than any feature on this list and it de-risks the most. | Weeks 3–4 — agreed, do it earlier |
| **6** | **Legal surface + parental consent record** | Blocks any under-13 signup the moment there's money involved. Small now, embarrassing later. | §7, treated as a cost not a task |
| **7** | **Self-hosted distribution push** (docs, Helm polish, image publish, selfhosted-community presence) | Zero-CAC channel that matches the existing code. The report cannot see this because it only surveys consumer app channels. | Absent |
| **8** | **Allowance as bookkeeping** (points→currency ledger, no card) | Captures most of the report's $4.99–$7.99 WTP rationale for a fraction of the card's cost and none of its regulatory exposure. | MVP #3, with jars + auto-payout + card |
| **9** | **Read-only week calendar** | Satisfies "see what's coming" without entering Cozi's category head-on. | MVP #2, full Cozi parity |
| **10** | **Teen mode** | Right instinct, wrong sequence: needs #4 first, otherwise there's no device to run it on. | MVP #5 |
| **11** | **"Invisible Labour" dashboard** | Genuinely differentiated and nearly free — completion rates and load balance are already derivable from `jobs` and `memberships`. Repackaging, not engineering. | MVP #4 / §6.1 |
| **12** | **Photo→chore AI demo** | Marketing artifact, not a subsystem. One endpoint, one demo video. | MVP #7 "post-MVP" — agreed |
| **—** | Debit card, meal planning, custody sync, smart home, native apps, Safe Harbor | Decline for now. Revisit each only with evidence that the target segment is reachable and retained. | Mixed into MVP/scale |

### The strategic fork the report hands you

The report's white space is **breadth** — be the one app that does calendar + chores + money + AI. Closing that gap means competing simultaneously with Cozi (calendar, 15 years of SEO), Greenlight (banking, $4.99/mo with a card), and your own engineering budget.

Choretle's available white space is **depth plus ownership** — the only chore engine with real scheduling rigor, an approval gate, kiosk mode, RLS-backed household tenancy, and the right to run it on your own box. That is a smaller market. It is also a market no one in the report's matrix is fighting for, with a CAC of roughly zero and no compliance vendor in the loop.

The report is worth following where it describes *structure* — fragmented category, nagging is the pain, teens churn, multi-household is unserved. It is worth ignoring where it describes *numbers* — market size, WTP, CAC — because it says so itself. And its MVP order should be inverted: Choretle already has the hard, unglamorous half built. The missing half is billing, reminders, and a legal surface — not a calendar and not an AI concierge.
