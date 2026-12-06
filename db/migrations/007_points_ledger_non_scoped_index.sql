-- Points ledger: forgiveness/amnesty/adjustment are not job-scoped (points-economy
-- plan §5).
--
-- 006's `idx_points_ledger_job_kind_cycle` excluded only the two verification
-- kinds, so an auto-forgiveness row that names its job (P3 associates a debit's
-- forgiveness with the debit's job) would be limited to one per (job, cycle).
-- Amnesty/forgiveness/adjustment are explicitly not unique, and more than one
-- debit on a job/cycle can each need its own offset. Recreate the index with the
-- non-job-scoped kinds excluded.

drop index if exists idx_points_ledger_job_kind_cycle;
create unique index if not exists idx_points_ledger_job_kind_cycle
  on points_ledger (job_id, kind, cycle)
  where job_id is not null
    and kind not in (
      'verification',
      'verification_reversal',
      'amnesty',
      'forgiveness',
      'adjustment'
    );
