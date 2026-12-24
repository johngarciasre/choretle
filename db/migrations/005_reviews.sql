-- Ownership, takeovers and the review queue (P0 of the ownership-reviews plan).
--
-- A review is a **proposed state change**, not "a completion": the row has to
-- say which change it proposes and who asked for it. `kind` splits one queue
-- into completion reviews and takeover requests without a second table; the two
-- assignee columns record the move a takeover proposes.
--
-- Safe to execute twice on one database: every column is `if not exists`, every
-- constraint is dropped before it is re-added, and both indexes are
-- `if not exists`. The reviewer runs this file twice on purpose.

-- ─── Columns ────────────────────────────────────────────────────────────────
--
-- `requested_by` is nullable here and enforced by the writer: development
-- databases still hold rows from the old manual POST, which never recorded an
-- asker, and a `NOT NULL` would fail on them. After this phase the only inserts
-- are ours.
--
-- `reviewer_id` keeps its name and means **the decider**; `requested_by` is the
-- asker. `approved_by` is left alone — on approve it always equals
-- `reviewer_id`.
alter table reviews
  add column if not exists kind            text not null default 'completion',
  add column if not exists requested_by    text,
  add column if not exists from_assignee   text,
  add column if not exists to_assignee     text,
  add column if not exists decision_source text,   -- 'leader' | 'owner' | 'requester' | 'system'
  add column if not exists decided_at      timestamptz,
  add column if not exists expires_at      timestamptz;

-- ─── Checks ─────────────────────────────────────────────────────────────────
alter table reviews drop constraint if exists reviews_kind_check;
alter table reviews add constraint reviews_kind_check
  check (kind in ('completion','takeover'));

-- `expired` and `cancelled` are real outcomes, not deletes: the row keeps the
-- record of who asked and what happened to the request.
alter table reviews drop constraint if exists reviews_status_check;
alter table reviews add constraint reviews_status_check
  check (status in ('pending','approved','rejected','cancelled','expired'));

alter table reviews drop constraint if exists reviews_decision_source_check;
alter table reviews add constraint reviews_decision_source_check
  check (decision_source is null or decision_source in ('leader','owner','requester','system'));

-- ─── Indexes ────────────────────────────────────────────────────────────────
--
-- One pending item of each kind per job. Requests cannot stack; a resolved row
-- does not block the next request.
create unique index if not exists idx_reviews_pending_kind
  on reviews (job_id, kind) where status = 'pending';

-- The queue reads a household's pending items; expiry scans by deadline.
create index if not exists idx_reviews_household_pending
  on reviews (household_id, status, kind);
create index if not exists idx_reviews_expiry
  on reviews (expires_at) where status = 'pending' and kind = 'takeover';
