-- Points economy, part 1b: transaction links (points-economy plan §5, §6).
--
-- The ledger is history, and history needs to say what caused what. Two shapes
-- are enough:
--
--   * `points_ledger.previous_transaction_id` — a single backref. A reversal
--     points at the row it reverses; an automatic forgiveness points at the
--     debit it immediately offset.
--   * `points_ledger_links` — one-to-many. An explicit amnesty/forgiveness can
--     cover several debits, so it has no single "previous".
--
-- `relation` is free text; the writers currently emit `reversal`,
-- `auto_forgiveness` (reserved, no link rows are written for the single backref),
-- `amnesty` and `forgiveness`. No foreign keys: ledger rows and the links
-- between them are history and must not cascade away with a job or a review.
--
-- Re-runnable: columns/tables/indexes are `if not exists`, policies are dropped
-- before re-created, and every backfill only touches NULL/empty state.

-- ─── Single backref ─────────────────────────────────────────────────────────
alter table points_ledger add column if not exists previous_transaction_id text;

-- ─── One-to-many links ──────────────────────────────────────────────────────
create table if not exists points_ledger_links (
  from_id  text not null,
  to_id    text not null,
  relation text not null,
  primary key (from_id, to_id, relation)
);

create index if not exists idx_points_ledger_links_to
  on points_ledger_links (to_id);

-- ─── Backfill: reversals point at the row they reverse ──────────────────────
--
-- Deterministic pairings, and only when the reverse actually names exactly one
-- candidate. A reversal written by the new code already has its backref and is
-- left alone.
update points_ledger r
   set previous_transaction_id = (
         select p.id
           from points_ledger p
          where p.kind = 'work'
            and p.job_id = r.job_id
            and p.cycle = r.cycle
            and p.user_id = r.user_id
          limit 1)
 where r.kind = 'work_reversal'
   and r.previous_transaction_id is null
   and r.job_id is not null
   and (select count(*)
          from points_ledger p
         where p.kind = 'work'
           and p.job_id = r.job_id
           and p.cycle = r.cycle
           and p.user_id = r.user_id) = 1;

update points_ledger r
   set previous_transaction_id = (
         select p.id
           from points_ledger p
          where p.kind = 'assignment'
            and p.source = 'completion'
            and p.job_id = r.job_id
            and p.cycle = r.cycle
            and p.user_id = r.user_id
          limit 1)
 where r.kind = 'assignment_reversal'
   and r.previous_transaction_id is null
   and r.job_id is not null
   and (select count(*)
          from points_ledger p
         where p.kind = 'assignment'
           and p.source = 'completion'
           and p.job_id = r.job_id
           and p.cycle = r.cycle
           and p.user_id = r.user_id) = 1;

update points_ledger r
   set previous_transaction_id = (
         select p.id
           from points_ledger p
          where p.kind = 'verification'
            and p.review_id = r.review_id
            and p.cycle = r.cycle
          limit 1)
 where r.kind = 'verification_reversal'
   and r.previous_transaction_id is null
   and r.review_id is not null
   and (select count(*)
          from points_ledger p
         where p.kind = 'verification'
           and p.review_id = r.review_id
           and p.cycle = r.cycle) = 1;

-- ─── Backfill: automatic forgiveness points at its debit ────────────────────
update points_ledger f
   set previous_transaction_id = (
         select d.id
           from points_ledger d
          where d.covered_by = f.id
          limit 1)
 where f.kind = 'forgiveness'
   and f.source = 'auto_forgiveness'
   and f.previous_transaction_id is null
   and (select count(*)
          from points_ledger d
         where d.covered_by = f.id) = 1;

-- ─── Backfill: explicit amnesty/forgiveness links every covered debit ───────
--
-- The join is the dangling-`covered_by` guard: a debit pointing at a row that
-- no longer exists simply does not produce a link. Auto-forgiveness is excluded
-- because the single column above already carries it.
insert into points_ledger_links (from_id, to_id, relation)
select c.id, d.id, c.kind
  from points_ledger d
  join points_ledger c on c.id = d.covered_by
 where d.covered_by is not null
   and d.points < 0
   and c.kind in ('amnesty', 'forgiveness')
   and not (c.kind = 'forgiveness' and c.source = 'auto_forgiveness')
on conflict do nothing;

-- ─── Row-level security ─────────────────────────────────────────────────────
--
-- Links carry no household_id. Isolation follows both ends into
-- `points_ledger`: a link is visible/insertable only when the row it comes from
-- and the row it points at are in the tenant. Checking one end alone would let
-- a tenant read or write a link that touches another household's ledger.
grant select, insert, update, delete on points_ledger_links to choretle_app;

alter table points_ledger_links enable row level security;

drop policy if exists points_ledger_links_tenant on points_ledger_links;
create policy points_ledger_links_tenant on points_ledger_links
  for all
  using (exists (select 1 from points_ledger pl
                  where pl.id = points_ledger_links.from_id
                    and pl.household_id = current_setting('app.household_id', true))
         and exists (select 1 from points_ledger pl2
                      where pl2.id = points_ledger_links.to_id
                        and pl2.household_id = current_setting('app.household_id', true)))
  with check (exists (select 1 from points_ledger pl
                       where pl.id = points_ledger_links.from_id
                         and pl.household_id = current_setting('app.household_id', true))
              and exists (select 1 from points_ledger pl2
                           where pl2.id = points_ledger_links.to_id
                             and pl2.household_id = current_setting('app.household_id', true)));
