# Script 02 — Join codes, adding members, tablet enrolment and picture PINs

> [All UAT scripts](../UAT_SCRIPTS.md) · [UAT runbook](../UAT.md) · [← Script 01](./01-leader-signin-dashboard-settings.md) · [Script 03 →](./03-authoring-tasks-slates-tags.md)
>
> **Never paste PINs, passwords, cookies or session tokens into an issue, a comment, or a log.** Record only the page URL, `x-request-id` response header, and a credential-free screenshot. Check [UAT.md §5](../UAT.md#5-known-limitations-do-not-file-as-defects) before filing a defect.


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

**Defect template & checklist:** see [UAT_SCRIPTS.md#defect-capture-checklist](../UAT_SCRIPTS.md#defect-capture-checklist).
