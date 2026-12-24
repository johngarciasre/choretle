-- Seasons & awards, part P1: multiple award rows per member and the new
-- household timezone default.
--
-- Re-runnable like 006/009/010. This migration deliberately does **not** rewrite
-- existing `households.timezone` rows: the human owns the seed/dev data and will
-- correct it to lore-accurate values. Only the column default changes.
--
-- A member can win several awards in one season (champion + Unicorn, say), so
-- the old `(period_id, user_id)` key is replaced by `(period_id, user_id,
-- award)`. Both names are dropped before the new one is added so a database
-- that already ran this migration, or one that re-ran 010 afterwards, ends in
-- the same state. The schema test execs 010 then 011 for that reason.

alter table households
  alter column timezone set default 'America/Los_Angeles';

alter table award_results
  drop constraint if exists award_results_period_id_user_id_key;
alter table award_results
  drop constraint if exists award_results_period_id_user_id_award_key;
alter table award_results
  add constraint award_results_period_id_user_id_award_key
  unique (period_id, user_id, award);
