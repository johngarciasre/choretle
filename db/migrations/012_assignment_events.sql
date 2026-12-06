-- Assignment events: one row per human assignment action, written by a trigger
-- (seasons & awards plan S9, §3, §6).
--
-- Leader-appreciation coupons must count *assignment actions* — the moment a
-- human put work on someone — independent of the points fee the ledger records.
-- The ledger is not that record: a fee is a points transaction (configurable,
-- and skipped entirely when fees are off), and it has no assignment timestamp.
-- A dedicated event table is the record, and a trigger is its only writer so
-- every path (create, claim, submit-claim, reassignment, completion-time claim,
-- takeover) is covered atomically with the assignment write. Routes have no
-- shared transaction (each `db.prepare(...).run()` autocommits), so an explicit
-- route-level write could be missed by a future path; a trigger cannot.
--
-- Re-runnable like 006/009/010: table, index and trigger are guarded, the
-- function is replaced. No backfill by design: events exist from this migration
-- forward. Historical assignments (and any ledger-only fees from before it) are
-- deliberately not reconstructed.
--
-- Deliberately no foreign keys: a record table like `points_ledger`, with the
-- household denormalised onto every row.

create table if not exists assignment_events (
  id            text primary key,
  household_id  text not null,
  job_id        text not null,
  assigned_to   text not null,
  assigned_by   text not null,
  created_at    timestamptz not null default now()
);

create index if not exists idx_assignment_events_household_user_created
  on assignment_events (household_id, assigned_by, created_at);

-- ─── The single writer: a jobs trigger ──────────────────────────────────────
--
-- Fire only when a human is recorded on both sides (`assigned_by` is NULL for
-- generation/reconcile/seed and must not count). On UPDATE, require an actual
-- change to the assignee or assigner, so a status/points-only write — an
-- uncomplete and re-complete, or a review decision — never duplicates an event.
-- The household comes from the job's list; a job whose list cannot be resolved
-- is skipped rather than guessed at.
create or replace function record_assignment_event() returns trigger
language plpgsql
as $$
declare
  hh_id text;
begin
  if new.assigned_to is null or new.assigned_by is null then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and old.assigned_to is not distinct from new.assigned_to
     and old.assigned_by is not distinct from new.assigned_by then
    return new;
  end if;

  select household_id into hh_id from lists where id = new.list_id;
  if hh_id is null then
    return new;
  end if;

  insert into assignment_events (id, household_id, job_id, assigned_to, assigned_by)
  values ('ae-' || gen_random_uuid(), hh_id, new.id, new.assigned_to, new.assigned_by);

  return new;
end
$$;

drop trigger if exists jobs_record_assignment_event on jobs;
create trigger jobs_record_assignment_event
  after insert or update of assigned_to, assigned_by on jobs
  for each row execute function record_assignment_event();

-- ─── Row-level security ────────────────────────────────────────────────────
--
-- Same model as 002_rls.sql and 006/009/010: the app role is not the owner, so
-- policies apply; ENABLE (not FORCE) keeps migrations and pre-tenant work
-- possible. The table carries `household_id`, so it gets the plain policy. The
-- trigger runs as the invoking role, whose assignment statement is already
-- scoped to this household.
grant select, insert, update, delete on assignment_events to choretle_app;

alter table assignment_events enable row level security;

drop policy if exists assignment_events_tenant on assignment_events;
create policy assignment_events_tenant on assignment_events
  for all
  using (household_id = current_setting('app.household_id', true))
  with check (household_id = current_setting('app.household_id', true));
