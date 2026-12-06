-- Points economy, part 1a: schema, RLS and backfill (points-economy plan §2.1,
-- §2.6, §3, §5).
--
-- This migration adds the storage the economy needs — a snapshot on jobs, the
-- signed points ledger, household settings, per-(slate task, user) adjustments
-- and decision provenance — and backfills existing data so the ledger's sum
-- matches every membership's cached `points_total` from the first day.
--
-- No awards are written here beyond the backfill; `jobCompletion` still pays the
-- cached total. Reusable by both migration runners and re-runnable by a test
-- that execs this file twice: columns are `if not exists`, constraints are
-- dropped before they are re-added, indexes and backfill inserts are guarded.

-- ─── Points are optional ────────────────────────────────────────────────────
--
-- Blank = "no default", 0 = an explicit zero. The old forced default is what made
-- every task silently worth 10 points.
alter table tasks alter column points drop default;
alter table tasks alter column points drop not null;

-- ─── Membership boost and un-completion MRU ─────────────────────────────────
alter table memberships
  add column if not exists points_bonus_pct integer not null default 0;
alter table memberships
  add column if not exists last_waive_uncompletion_penalty integer not null default 0;

alter table memberships drop constraint if exists memberships_points_bonus_pct_check;
alter table memberships add constraint memberships_points_bonus_pct_check
  check (points_bonus_pct between 0 and 35);

-- ─── Per-(slate task, user) adjustment ──────────────────────────────────────
--
-- Deliberately no foreign keys: a slate-task or slate delete is a route concern
-- and must not cascade points away. The tenant is reached through slate_tasks.
create table if not exists slate_task_user_adjustments (
  slate_task_id text not null,
  user_id       text not null,
  adjustment    integer not null default 0,
  primary key (slate_task_id, user_id)
);

-- ─── Job snapshot ───────────────────────────────────────────────────────────
--
-- `points` stays the final amount paid. These columns record how it was reached
-- so a later re-price can be explained, and `assigned_by` is the human who put
-- the work there (NULL for rotation/reconcile/system). Only `todo` rows re-price.
alter table jobs
  add column if not exists assigned_by        text,
  add column if not exists points_base        integer not null default 0,
  add column if not exists points_adjustment  integer not null default 0,
  add column if not exists points_bonus_pct   integer not null default 0,
  add column if not exists completion_cycle   integer not null default 0;

alter table jobs drop constraint if exists jobs_points_bonus_pct_check;
alter table jobs add constraint jobs_points_bonus_pct_check
  check (points_bonus_pct between 0 and 35);

-- ─── Points ledger ──────────────────────────────────────────────────────────
--
-- Signed amounts; the row is the record and `memberships.points_total` is the
-- cache. `cycle` distinguishes a re-completion from the first completion. The
-- unique keys are the award helper's idempotency: one job row per kind/cycle
-- and one verification row per review. Amnesty/forgiveness/adjustment are
-- deliberately not unique.
create table if not exists points_ledger (
  id             text primary key,
  household_id   text not null,
  user_id        text,
  job_id         text,
  review_id      text,
  kind           text not null,
  points         integer not null,
  cycle          integer not null default 0,
  actor_id       text,
  source         text,
  note           text,
  covered_by     text,
  covered_points integer not null default 0,
  created_at     timestamptz not null default now(),
  constraint points_ledger_kind_check check (kind in (
    'work',
    'assignment',
    'verification',
    'loss_penalty',
    'uncompletion_worker_penalty',
    'uncompletion_verifier_penalty',
    'work_reversal',
    'assignment_reversal',
    'verification_reversal',
    'amnesty',
    'forgiveness',
    'adjustment'
  ))
);

create index if not exists idx_points_ledger_household_user_created
  on points_ledger (household_id, user_id, created_at);

create unique index if not exists idx_points_ledger_review_kind
  on points_ledger (review_id, kind) where review_id is not null;

-- Verification is review-scoped, not job-scoped: a reject + resubmit + approve
-- cycle legitimately writes two `verification` rows for one job/cycle. Drop the
-- old definition first so a re-exec upgrades an existing database.
drop index if exists idx_points_ledger_job_kind_cycle;
create unique index if not exists idx_points_ledger_job_kind_cycle
  on points_ledger (job_id, kind, cycle)
  where job_id is not null
    and kind not in ('verification', 'verification_reversal');

-- ─── Household settings ─────────────────────────────────────────────────────
--
-- One row per household. Defaults are the plan's launch settings: everything on
-- except full forgiveness. Rates are percentages except the self-assign extra,
-- which is a number of points.
create table if not exists household_points_settings (
  household_id                    text primary key,
  points_enabled                  boolean not null default true,
  leaderboard_enabled             boolean not null default true,
  fees_enabled                    boolean not null default true,
  penalties_enabled               boolean not null default true,
  boost_enabled                   boolean not null default true,
  negative_balance_enabled        boolean not null default true,
  negative_from_undos             boolean not null default true,
  negative_from_lost              boolean not null default true,
  uncompletion_penalty_enabled    boolean not null default true,
  full_forgiveness_enabled        boolean not null default false,
  assignment_fee_pct              integer not null default 25
    check (assignment_fee_pct between 0 and 100),
  verification_fee_pct            integer not null default 25
    check (verification_fee_pct between 0 and 100),
  loss_penalty_pct                integer not null default 25
    check (loss_penalty_pct between 0 and 100),
  uncompletion_worker_penalty_pct integer not null default 25
    check (uncompletion_worker_penalty_pct between 0 and 100),
  false_verification_penalty_pct  integer not null default 100
    check (false_verification_penalty_pct between 0 and 100),
  self_assign_loss_extra_points   integer not null default 1
    check (self_assign_loss_extra_points >= 0)
);

-- ─── Decision provenance ────────────────────────────────────────────────────
--
-- `decision_source` becomes the deciding user's id (NULL for system);
-- `decision_role` is the display label. The old four-label check must go before
-- any user id is written into the column.
alter table reviews add column if not exists decision_role text;
alter table reviews drop constraint if exists reviews_decision_source_check;

-- ─── Backfill: settings row per existing household ──────────────────────────
insert into household_points_settings (household_id)
select id from households
on conflict (household_id) do nothing;

-- ─── Backfill: review provenance ────────────────────────────────────────────
--
-- Only **decided** provenance is migrated, so a pending review keeps a NULL
-- role and source until `applyReview` decides it. A re-run cannot overwrite a
-- role or a user id that is already set. When the old label cannot name a human
-- (a system decision, or no reviewer), `reviewer_id` is cleared with the source
-- so the two agree. The CASE expressions read the old row, so assigning
-- `decision_source`/`reviewer_id` in the same UPDATE is safe.
update reviews
   set decision_role = case
         when decision_source = 'system' then 'system'
         when reviewer_id is null then 'system'
         when decision_source = 'owner' then 'owner'
         when decision_source = 'requester' then 'requester'
         when exists (
           select 1 from memberships m
            where m.user_id = reviews.reviewer_id
              and m.household_id = reviews.household_id
              and m.role = 'helper'
         ) then 'helper'
         else 'leader'
       end,
       decision_source = case
         when decision_source = 'system' then null
         when reviewer_id is null then null
         else reviewer_id
       end,
       reviewer_id = case
         when decision_source = 'system' then null
         when reviewer_id is null then null
         else reviewer_id
       end
 where decision_role is null
   and status <> 'pending';

alter table reviews drop constraint if exists reviews_decision_role_check;
alter table reviews add constraint reviews_decision_role_check
  check (decision_role is null or decision_role in ('leader','helper','owner','requester','system'));

-- ─── Backfill: job snapshots ────────────────────────────────────────────────
--
-- Legacy rows only: an all-zero snapshot with a non-zero final total. A row a
-- later writer has already priced (adjustment or bonus set) is left alone.
update jobs
   set points_base = points
 where points_base = 0
   and points_adjustment = 0
   and points_bonus_pct = 0
   and points <> 0;

-- ─── Backfill: completed work ───────────────────────────────────────────────
--
-- Deterministic ids make the insert re-runnable without a sequence. The
-- household comes from the list, which is the job's tenant path.
insert into points_ledger
  (id, household_id, user_id, job_id, kind, points, cycle, source, note, created_at)
select 'pl-backfill-work-' || j.id,
       l.household_id,
       j.assigned_to,
       j.id,
       'work',
       j.points,
       0,
       'backfill',
       'Backfill: completed work paid before the points ledger existed',
       coalesce(j.completed_at, j.updated_at, now())
  from jobs j
  join lists l on l.id = j.list_id
 where j.status = 'done'
   and j.assigned_to is not null
on conflict do nothing;

-- ─── Backfill: opening balance ──────────────────────────────────────────────
--
-- The ledger must sum to the cached total. The difference between the cache and
-- the work rows is an opening adjustment; skip memberships that already agree.
insert into points_ledger
  (id, household_id, user_id, kind, points, cycle, source, note, created_at)
select 'pl-backfill-adjust-' || m.household_id || '-' || m.user_id,
       m.household_id,
       m.user_id,
       'adjustment',
       (m.points_total - coalesce(w.total, 0))::int,
       0,
       'backfill',
       'Backfill: opening balance so the ledger matches the cached total',
       now()
  from memberships m
  left join (
    select household_id, user_id, sum(points)::int as total
      from points_ledger
     where kind = 'work'
     group by household_id, user_id
  ) w on w.household_id = m.household_id and w.user_id = m.user_id
 where m.points_total - coalesce(w.total, 0) <> 0
on conflict do nothing;

-- ─── Row-level security ─────────────────────────────────────────────────────
--
-- Same model as 002_rls.sql: the app role is not the owner, so policies apply;
-- ENABLE (not FORCE) keeps migrations and pre-tenant sign-in working. The two
-- tables that carry household_id get the plain policy; adjustments have no such
-- column, so isolation follows slate_tasks -> slates, exactly like slate_tasks.

grant select, insert, update, delete on points_ledger to choretle_app;
grant select, insert, update, delete on household_points_settings to choretle_app;
grant select, insert, update, delete on slate_task_user_adjustments to choretle_app;

alter table points_ledger              enable row level security;
alter table household_points_settings  enable row level security;
alter table slate_task_user_adjustments enable row level security;

drop policy if exists points_ledger_tenant on points_ledger;
create policy points_ledger_tenant on points_ledger
  for all
  using (household_id = current_setting('app.household_id', true))
  with check (household_id = current_setting('app.household_id', true));

drop policy if exists household_points_settings_tenant on household_points_settings;
create policy household_points_settings_tenant on household_points_settings
  for all
  using (household_id = current_setting('app.household_id', true))
  with check (household_id = current_setting('app.household_id', true));

drop policy if exists slate_task_user_adjustments_tenant on slate_task_user_adjustments;
create policy slate_task_user_adjustments_tenant on slate_task_user_adjustments
  for all
  using (exists (select 1 from slate_tasks st
                  join slates s on s.id = st.slate_id
                 where st.id = slate_task_user_adjustments.slate_task_id
                   and s.household_id = current_setting('app.household_id', true)))
  with check (exists (select 1 from slate_tasks st
                       join slates s on s.id = st.slate_id
                      where st.id = slate_task_user_adjustments.slate_task_id
                        and s.household_id = current_setting('app.household_id', true)));
