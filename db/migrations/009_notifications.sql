-- Notifications: the event bus and the per-recipient inbox (notifications plan
-- §2).
--
-- `notification_events` is the bus's record — one row per published fact.
-- `notifications` are per-recipient inbox rows, materialised at publish time so
-- read/unread stays personal and later membership changes never rewrite who got
-- what. Deliberately no foreign keys: these are record tables, like
-- `job_history` and `points_ledger`; cleanup is a retention sweep, not a
-- cascade.
--
-- Re-runnable like 006: tables and indexes are `if not exists`, policies are
-- dropped before they are re-created. Schema, grants and RLS in one file.

-- ─── The bus ────────────────────────────────────────────────────────────────
--
-- `payload` holds display facts only (names, numbers, ids); copy is rendered at
-- read time. `actor_user_id` NULL means system. `dedupe_key` NULL means the
-- event is not idempotent and may be published repeatedly.
create table if not exists notification_events (
  id             text primary key,
  household_id   text not null,
  type           text not null,
  payload        jsonb not null default '{}'::jsonb,
  actor_user_id  text,                -- NULL = system
  dedupe_key     text,               -- NULL = not idempotent (allowed repeatedly)
  created_at     timestamptz not null default now()
);

create index if not exists idx_notification_events_household
  on notification_events (household_id, created_at desc);

-- N7: a partial unique index; Postgres treats NULL dedupe keys as distinct.
create unique index if not exists idx_notification_events_dedupe
  on notification_events (household_id, dedupe_key) where dedupe_key is not null;

-- ─── The inbox ──────────────────────────────────────────────────────────────
--
-- One row per recipient per event. `read_at` NULL means unread. The partial
-- index serves the unread badge without scanning the read history.
create table if not exists notifications (
  id                text primary key,
  event_id          text not null,
  household_id      text not null,
  recipient_user_id text not null,
  read_at           timestamptz,
  created_at        timestamptz not null default now()
);

create index if not exists idx_notifications_inbox
  on notifications (household_id, recipient_user_id, created_at desc);

create index if not exists idx_notifications_unread
  on notifications (recipient_user_id) where read_at is null;

-- ─── Row-level security ─────────────────────────────────────────────────────
--
-- Same model as 002_rls.sql and 006: the app role is not the owner, so policies
-- apply; ENABLE (not FORCE) keeps migrations and pre-tenant work possible.
-- Both tables carry `household_id`, so both get the plain policy. Recipient
-- privacy is the route's filter (N6), not a policy: notifications are personal,
-- but `restricted_board_scope` never widens or narrows this read — the route
-- always filters `recipient_user_id = auth.userId`.
grant select, insert, update, delete on notification_events to choretle_app;
grant select, insert, update, delete on notifications to choretle_app;

alter table notification_events enable row level security;
alter table notifications       enable row level security;

drop policy if exists notification_events_tenant on notification_events;
create policy notification_events_tenant on notification_events
  for all
  using (household_id = current_setting('app.household_id', true))
  with check (household_id = current_setting('app.household_id', true));

drop policy if exists notifications_tenant on notifications;
create policy notifications_tenant on notifications
  for all
  using (household_id = current_setting('app.household_id', true))
  with check (household_id = current_setting('app.household_id', true));
