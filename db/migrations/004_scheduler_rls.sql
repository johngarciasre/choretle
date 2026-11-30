-- Scheduler tables join the tenant contract.
--
-- 003_generation.sql created `scheduler_runs` and `run_units` and granted them to
-- `choretle_app`, but only that — every other table in 002_rls.sql also has row
-- level security. Two consequences, one live and one latent:
--
--   * `lastFinishedRun()` is read from `/api/dashboard`, which runs inside a
--     tenant scope. Without RLS it reads a *global* run record as the tenant
--     role, so the isolation the rest of the app relies on simply does not apply.
--   * `run_units` carries `household_id` and is the first tenant-keyed table
--     without a policy. Nothing reads it over HTTP today; the next feature that
--     surfaces per-household retries would inherit the hole.
--
-- The scheduler itself is unaffected: the tick runs outside a tenant scope, as
-- the owner, and the owner bypasses policies (ENABLE, not FORCE — same contract
-- as 002_rls.sql). So a policy here constrains tenant-scoped reads without
-- hiding households from the tick's own planning query.

alter table run_units enable row level security;

create policy run_units_tenant on run_units
  using (household_id = current_setting('app.household_id', true));

-- A run record is about the scheduler, not about one household: it is a global
-- row by design, and the dashboard only reads the most recent one. Enabled with a
-- permissive policy so the intent is explicit rather than accidental — and so a
-- future per-household run record has to make a deliberate choice.
alter table scheduler_runs enable row level security;

create policy scheduler_runs_readable on scheduler_runs
  using (true);
