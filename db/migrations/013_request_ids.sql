-- Request-id persistence (observability P2, O15/O16; amendments A1/A4).
--
-- The request id is the only correlation key the logs carry (O3 forbids ids in
-- log lines), so every record table stamps the request (or `tick:<runId>`) that
-- produced the row and indexes it for the forensics lookup. 013 because 010-012
-- are the seasons & awards migrations.
--
-- Record tables only: no foreign keys, no RLS changes, no RESET_TABLES change —
-- all five tables already exist. Re-runnable like 006/009: columns and indexes
-- are `if not exists`, so a second exec is a no-op.

-- ─── Request-id columns ─────────────────────────────────────────────────────
--
-- Nullable: rows written outside a request (legacy data, owner-only paths) have
-- no request id, and the column must not make those inserts fail.
alter table job_history          add column if not exists request_id text;
alter table points_ledger        add column if not exists request_id text;
alter table reviews              add column if not exists request_id text;
alter table notification_events  add column if not exists request_id text;
alter table notifications        add column if not exists request_id text;

create index if not exists idx_job_history_request_id         on job_history (request_id);
create index if not exists idx_points_ledger_request_id       on points_ledger (request_id);
create index if not exists idx_reviews_request_id             on reviews (request_id);
create index if not exists idx_notification_events_request_id on notification_events (request_id);
create index if not exists idx_notifications_request_id       on notifications (request_id);

-- ─── Reverse-lookup indices (A4) ────────────────────────────────────────────
--
-- The admin dashboard also answers "what did this member do?", which needs these
-- columns indexed. `job_history.user_id` is nullable (system transitions write
-- NULL), so its index is partial: a `user_id = ?` lookup can never match NULL, and
-- the partial keeps the large auto/system history out of the index.
create index if not exists idx_job_history_user_id
  on job_history (user_id) where user_id is not null;
create index if not exists idx_reviews_reviewer_id
  on reviews (reviewer_id);
create index if not exists idx_reviews_requested_by
  on reviews (requested_by);
create index if not exists idx_notification_events_actor_user_id
  on notification_events (actor_user_id);
