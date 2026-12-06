-- Seasons & awards, part P0: schema, settings columns, RLS and backfill
-- (seasons & awards plan §2, S1-S2, S9).
--
-- `award_periods` is the season calendar, `award_results` the frozen close
-- snapshot and `coupons` the awards a close issues. Deliberately no foreign
-- keys: these are record tables like `points_ledger`; the household is
-- denormalised onto every row and cleanup is a retention concern, not a
-- cascade.
--
-- Re-runnable like 006/009: tables and columns are `if not exists`,
-- constraints are dropped before they are re-added, and the backfill is guarded
-- by "no open period". The test suite execs this file twice.

-- ─── Season calendar ───────────────────────────────────────────────────────
--
-- `starts_on`/`ends_on` are household-local `YYYY-MM-DD` keys; `ends_on` is
-- inclusive. The unique key is the structural idempotency for close (S6).
create table if not exists award_periods (
  id            text primary key,
  household_id  text not null,
  season_index  integer not null,
  starts_on     text not null,          -- YYYY-MM-DD, household-local
  ends_on       text not null,          -- inclusive
  closed_at     timestamptz
);

alter table award_periods
  drop constraint if exists award_periods_household_id_season_index_key;
alter table award_periods
  add constraint award_periods_household_id_season_index_key
  unique (household_id, season_index);

-- ─── Frozen close snapshot ─────────────────────────────────────────────────
--
-- `rank` is NULL for participation-only rows. `award` is one of
-- 'champion'|'runner_up'|'third_place'|'unicorn'|'participation'.
create table if not exists award_results (
  id               text primary key,
  period_id        text not null,
  household_id     text not null,
  user_id          text not null,
  net_points       integer not null,
  tasks_completed  integer not null,
  rank             integer,             -- NULL for participation-only rows
  award            text not null
);

alter table award_results
  drop constraint if exists award_results_period_id_user_id_key;
alter table award_results
  add constraint award_results_period_id_user_id_key
  unique (period_id, user_id);

-- ─── Coupons ───────────────────────────────────────────────────────────────
--
-- `kind` is 'unicorn_time' | 'leader_appreciation'. `used_at` NULL means
-- redeemable; `used_by` records the holder who redeemed or the leader who
-- voided it.
create table if not exists coupons (
  id            text primary key,
  household_id  text not null,
  user_id       text not null,
  period_id     text,
  kind          text not null,
  label         text not null,
  used_at       timestamptz,
  used_by       text
);

-- ─── Household settings additions ─────────────────────────────────────────
alter table household_points_settings
  add column if not exists awards_enabled      boolean not null default true,
  add column if not exists unicorn_enabled     boolean not null default true,
  add column if not exists coupons_enabled     boolean not null default true,
  add column if not exists season_length_weeks integer not null default 2;

alter table household_points_settings
  drop constraint if exists household_points_settings_season_length_weeks_check;
alter table household_points_settings
  add constraint household_points_settings_season_length_weeks_check
  check (season_length_weeks >= 1);

-- ─── Backfill: one open season per enabled household ──────────────────────
--
-- The start is the migration day **on the household's clock**, never the
-- server's; the end is the inclusive end of the configured week window in the
-- same local wall-clock terms. Guarded by "no open period" and `on conflict`
-- so a retry never duplicates.
insert into award_periods (id, household_id, season_index, starts_on, ends_on)
select 'ap-backfill-' || s.household_id,
       s.household_id,
       1,
       to_char(now() at time zone h.timezone, 'YYYY-MM-DD'),
       to_char(
         (now() at time zone h.timezone)
           + make_interval(days => s.season_length_weeks * 7 - 1),
         'YYYY-MM-DD'
       )
  from household_points_settings s
  join households h on h.id = s.household_id
 where s.awards_enabled = true
   and not exists (
     select 1 from award_periods p
      where p.household_id = s.household_id
        and p.closed_at is null
   )
on conflict do nothing;

-- ─── Row-level security ───────────────────────────────────────────────────
--
-- Same model as 002_rls.sql and 006: the app role is not the owner, so policies
-- apply; ENABLE (not FORCE) keeps migrations and pre-tenant work possible. All
-- three tables carry `household_id`, so all three get the plain policy.
grant select, insert, update, delete on award_periods to choretle_app;
grant select, insert, update, delete on award_results to choretle_app;
grant select, insert, update, delete on coupons to choretle_app;

alter table award_periods enable row level security;
alter table award_results enable row level security;
alter table coupons       enable row level security;

drop policy if exists award_periods_tenant on award_periods;
create policy award_periods_tenant on award_periods
  for all
  using (household_id = current_setting('app.household_id', true))
  with check (household_id = current_setting('app.household_id', true));

drop policy if exists award_results_tenant on award_results;
create policy award_results_tenant on award_results
  for all
  using (household_id = current_setting('app.household_id', true))
  with check (household_id = current_setting('app.household_id', true));

drop policy if exists coupons_tenant on coupons;
create policy coupons_tenant on coupons
  for all
  using (household_id = current_setting('app.household_id', true))
  with check (household_id = current_setting('app.household_id', true));
