-- RLS for rotations and schema_migrations.
--
-- `rotations` is the last tenant table without row-level security. It carries no
-- `household_id` of its own: a rotation belongs to a household through its
-- parent slate (`rotations.slate_id -> slates.household_id`), so its policy
-- reaches through the slate the same way `slate_tasks` and `slate_tags` do.
--
-- ENABLE, deliberately not FORCE: the owner connection used by migrations, the
-- seed, sign-in and the tick keeps bypassing policies. Every tenant-scoped
-- request runs as `choretle_app` with `app.household_id` set, and a Supabase
-- PostgREST request has no setting, so it sees nothing.
--
-- `schema_migrations` holds no household data, but it lives in the public schema
-- that Supabase exposes to `anon`/`authenticated`. RLS with no policy keeps it
-- readable only by the owner/service role; the migration runner is the owner, so
-- it is unaffected.

alter table rotations enable row level security;

drop policy if exists rotations_tenant on rotations;
create policy rotations_tenant on rotations
  for all
  using (exists (
    select 1 from slates s
     where s.id = rotations.slate_id
       and s.household_id = current_setting('app.household_id', true)))
  with check (exists (
    select 1 from slates s
     where s.id = rotations.slate_id
       and s.household_id = current_setting('app.household_id', true)));

grant select, insert, update, delete on rotations to choretle_app;

alter table schema_migrations enable row level security;
