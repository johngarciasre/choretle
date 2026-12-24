# Seasons & awards — session handoff

Merged to `main` at `defacc2` (7 Dec 2026). `production` untouched. The plan is archived at
`/home/fezzik/.opencode/plan/archive/seasons-awards-plan.md`; the superseded stub is
`archive/points-awards-notifications-stub.md` beside it. This document is history: live state is
`STATUS.md`, `docs/agents/gaps.md` and `docs/agents/next.md`.

## Phase map

| Phase | Commit | Scope |
|---|---|---|
| P0 | `4d4c6a7` (merge `51b81c9`) | Migration `010_seasons_awards.sql` (periods/results/coupons + four settings columns + guarded backfill), `src/lib/awards/seasons.ts` window math, settings API read/write. |
| P1 | `1e6a0fa` (merge `4012aab`) | `src/lib/awards/close.ts` (open/close/rank/awards/coupons, `ensureSeasonRoll`), tick roll. |
| P1 fix | `ebd2ae0` (merge `1e63eae`) | Migration `011` (LA timezone default, multi-award unique key) and `012` (`assignment_events` trigger): leader coupons count assignment actions, not fees. |
| P2 | `14c0d74` (merge `3120789`) | `src/lib/awards/notify.ts`; `season_closed`/`coupon_awarded` registry, copy, payloads; publish after the close commit. |
| P3 | `38f13ae` (merge `852a5a0`) | `src/lib/awards/standings.ts`, season API routes, `/seasons`, `/seasons/[id]/ceremony`, confetti, nav. |
| P4 | `612c889` (merge `23f8c3f`) | Coupon reads/redemption, wallet on `/profile/[id]`, `/profile` redirect, server-rendered printable certificates. |
| P5 | `853c637` (merge `f02afd1`) | Demo seasons in `scripts/seed.mjs`, four awards settings controls, `close.test` determinism pin. |
| Final | `41e034d` (merge `e1fabc5`) | Certificates serve members removed after close; ceremony reads the frozen roster. |
| Merge | `defacc2` | `feat/seasons-awards` → `main`. |

## Decisions worth keeping

- **A day key is a `YYYY-MM-DD` local date.** Season windows use `startOfLocalDay(starts_on, tz)` and
  the exclusive next-day boundary; no `::date` on `created_at`, no `+24h`.
- **Seasons chain; they do not align to the calendar.** Season 1 starts the day awards were enabled;
  each is `season_length_weeks` (default 2) long; the next starts the day after the previous ends.
  A settings change applies from the next boundary.
- **New households default to `America/Los_Angeles`** (migration 011 changes the column default only;
  existing rows are human-owned and not rewritten).
- **A closed season is frozen.** `award_results` is written once in the single close transaction;
  later ledger corrections land in the open season. Certificates and the ceremony read only it.
- **A member can hold several award rows** in one period: unique `(period_id, user_id, award)`.
- **Leader coupons count assignment actions**, recorded by the `assignment_events` trigger, not fee
  ledger rows. Each action counts (self-assignments included); no backfill before migration 012.
  Turning points off preserves those events, so pending coupon credit survives the reset.
- **Notifications are fire-and-forget after commit**, dedupe `season-closed-<periodId>` /
  `coupon-<couponId>`.
- **Visibility is `showCompetitive` + `awardsEnabled`** on standings, ceremony and certificates;
  a restricted kid session sees the same roster the kiosk leaderboard shows.
- **Certificates render from `award_results` only.** The running-balance line is the one live
  membership dependency, so a member who left gets a certificate without it; the ceremony's roster
  read uses `suspendTenant` with an explicit household filter for the same reason.
- **The seed is destructive-rebuild per household** and now seeds a finished season + chained open
  season with frozen results derived from real ledger rows, plus one Unicorn coupon.

## Migrations

`010`–`012` are re-runnable (guarded tables/indexes/policies, `create or replace function`,
`drop trigger` before recreate). `011` only changes the default; `012` briefly locks `jobs` while
creating its trigger. The 010 backfill is guarded and `on conflict`-safe against `ensureOpenSeason`.
`award_periods`/`award_results`/`coupons`/`assignment_events` are in `RESET_TABLES`.

## Verification at merge

- 90 files / 1106 tests, green in the pinned `America/Los_Angeles` and `Asia/Tokyo`.
- `npm run build` clean apart from the three known Turbopack warnings.
- Per-phase reviews plus one whole-branch review (`.reviews/` outside git); lint 0 errors.

## Seams recorded for later (none blocks merge)

- Three copies of the S3 comparator (`close.ts` inline, `standings.ts` exported, `seed.mjs`); the
  drift-guard test pins live vs frozen ordering.
- `CloseSeasonResult.resultRows`/`couponRows` have no readers.
- Formatting/avatar helpers duplicated between the two seasons pages.
- `/profile` fetches `/api/auth/me` twice.
- The seed's `pg` branch has never run (PGlite only).
- No React render harness: the seasons UI and wallet are JSX/build-reviewed; certificate HTML and
  all data paths are asserted by tests.
