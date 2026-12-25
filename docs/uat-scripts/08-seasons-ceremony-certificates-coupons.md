# Script 08 — Seasons, ceremony, certificates and coupons

> [All UAT scripts](../UAT_SCRIPTS.md) · [UAT runbook](../UAT.md) · [← Script 07](./07-points-ledger-settings-forgiveness.md) · [Script 09 →](./09-notifications-inbox-bell.md)
>
> **Never paste PINs, passwords, cookies or session tokens into an issue, a comment, or a log.** Record only the page URL, `x-request-id` response header, and a credential-free screenshot. Check [UAT.md §5](../UAT.md#5-known-limitations-do-not-file-as-defects) before filing a defect.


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

**Defect template & checklist:** see [UAT_SCRIPTS.md#defect-capture-checklist](../UAT_SCRIPTS.md#defect-capture-checklist).
