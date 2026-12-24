-- Chore generation: converge key, assignment modes, stable slate_tasks ids.
--
-- P0 of /home/fezzik/.opencode/plan/generation-trigger.md (§4). Everything later
-- depends on the index and on the columns existing before code writes them.

-- ─── The converge key ───────────────────────────────────────────────────────
--
-- Converge needs a key, and the key has to be immutable. `assigned_to` cannot be
-- in it: a helper claiming a pool job (or a leader reassigning one) changes
-- assigned_to, which retires the old key and lets the next converge run insert a
-- fresh duplicate. So the generator stamps its own slot once and never touches it
-- again. It is machinery, not data, and is never displayed.
--
-- Values: a cast member's user id in `rotate` / `all` mode, the literal 'pool'
-- for an unassigned pool job. Null only on one-off chores, which the partial
-- predicate excludes.
alter table jobs
  add column if not exists generation_slot text;

create unique index if not exists idx_jobs_list_slate_task_slot
  on jobs (list_id, slate_task_id, generation_slot)
  where slate_task_id is not null;

-- ─── Assignment mode ────────────────────────────────────────────────────────
--
-- How a slate distributes work: one at a time, to everyone, or to whoever grabs
-- it. `rotate` with no rotation rows still falls back to pool, which is exactly
-- what happens today, so no existing slate changes behavior.
alter table slates
  add column if not exists assignment_mode text not null default 'rotate';

alter table slates drop constraint if exists slates_assignment_mode_check;
alter table slates add constraint slates_assignment_mode_check
  check (assignment_mode in ('rotate','all','pool'));

-- ─── rotations: interval_days -> holds_for ──────────────────────────────────
--
-- Occurrence-anchored rotation (D16) changes what this number means: from
-- "calendar days per turn" to "consecutive occurrences one person keeps". Every
-- row in the app currently holds 7, because the rotations UI hardcodes it, and
-- the old code divided elapsed days by it. Read as occurrences, 7 would hand a
-- weekly slate to the same person for seven weeks. Renaming forces every reader
-- to be visited, and 1 is the faithful translation for the weekly case the UI
-- actually creates: next person, every occurrence.
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_name = 'rotations' and column_name = 'interval_days'
  ) then
    alter table rotations rename column interval_days to holds_for;
  end if;
end
$$;

update rotations set holds_for = 1;
alter table rotations alter column holds_for set default 1;

-- ─── Stable slate_tasks ids ─────────────────────────────────────────────────
--
-- slate_tasks ids were positional: the tasks PUT deleted every row and
-- re-inserted `stask-<slate>-<index>`, so reordering a slate renumbered ids that
-- jobs already point at, and six reporting surfaces then read yesterday's
-- "Trash" as "Dishes". Converge and reconcile both key on slate_task_id, so
-- identity has to be stable first: `stask-<slate>-<task>` behind a unique
-- (slate_id, task_id).

-- 1. Remap existing jobs to the order-independent id, while the old rows exist.
update jobs j
   set slate_task_id = 'stask-' || st.slate_id || '-' || st.task_id
  from slate_tasks st
 where j.slate_task_id = st.id;

-- 2. Drop rows that would collide under the new key.
delete from slate_tasks a
 using slate_tasks b
 where a.slate_id = b.slate_id
   and a.task_id = b.task_id
   and a.id > b.id;

create unique index if not exists idx_slate_tasks_slate_task
  on slate_tasks (slate_id, task_id);

-- 3. Two passes, so the primary key never sees a transient collision.
update slate_tasks set id = 'migrating-' || id;
update slate_tasks set id = 'stask-' || slate_id || '-' || task_id;

-- ─── Run plan and run record ────────────────────────────────────────────────
--
-- One row per tick execution. Used by P5; the table exists now so the schema is
-- complete before any writer lands.
create table if not exists scheduler_runs (
  id             text primary key,
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  households_due integer not null default 0,
  units_planned  integer not null default 0,
  units_done     integer not null default 0,
  units_failed   integer not null default 0,
  jobs_created   integer not null default 0,
  jobs_lost      integer not null default 0,
  jobs_auto_done integer not null default 0,
  error          text
);

-- One work unit per household per local day. The unique key is the lock.
create table if not exists run_units (
  id               text primary key,
  household_id     text not null,
  local_date       text not null,
  slot             text not null default 'day',
  due_at           timestamptz not null,
  status           text not null default 'pending'
                   check (status in ('pending','running','done','failed','skipped')),
  attempts         integer not null default 0,
  claimed_at       timestamptz,
  lease_expires_at timestamptz,
  last_error       text,
  created_at       timestamptz not null default now(),
  unique (household_id, local_date, slot)
);
create index if not exists idx_run_units_due on run_units (status, due_at);

-- Backlog and expiry both scan by status/date.
create index if not exists idx_jobs_backlog on jobs (status, due_date)
  where status in ('todo','doing');

-- ─── Lists gain a terminal state ────────────────────────────────────────────
--
-- So "active" stops meaning "ever created".
alter table lists drop constraint if exists lists_status_check;
alter table lists add constraint lists_status_check
  check (status in ('active','closed','archived'));

-- ─── Restricted board scope (D13) ───────────────────────────────────────────
--
-- Kept age-agnostic (D26): what a restricted session may see. 'own' = only their
-- own jobs, 'household' = everyone's. Read through isRestrictedSession(), never
-- through a role literal.
alter table households
  add column if not exists restricted_board_scope text not null default 'own';

alter table households drop constraint if exists households_restricted_board_scope_check;
alter table households add constraint households_restricted_board_scope_check
  check (restricted_board_scope in ('own','household'));

-- The scheduler tables are written by the tick outside tenant scope; the app
-- role still needs the grants 002_rls.sql gave the tables that existed then.
grant select, insert, update, delete on scheduler_runs to choretle_app;
grant select, insert, update, delete on run_units to choretle_app;
