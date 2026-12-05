/**
 * The one writer of awarded points (points-economy plan §5, §6).
 *
 * A ledger row is the record; `memberships.points_total` is a cache of the sum.
 * The unique indexes on `points_ledger` are the idempotency: a second award for
 * the same `(job_id, kind, cycle)` or `(review_id, kind)` inserts nothing and
 * changes no total.
 *
 * A caller that passes `db` owns the transaction: the insert and the membership
 * update run on that handle, and a membership update that moves no row throws so
 * the caller's transaction rolls back. Without `db`, the helper owns a
 * transaction of its own, so the ledger row and the cache cannot disagree after
 * a failure part-way through.
 */
import { getDb, withTx } from "@/db";
import { getHouseholdPointsSettings } from "./settings";

export type LedgerKind =
  | "work"
  | "assignment"
  | "verification"
  | "loss_penalty"
  | "uncompletion_worker_penalty"
  | "uncompletion_verifier_penalty"
  | "work_reversal"
  | "assignment_reversal"
  | "verification_reversal"
  | "amnesty"
  | "forgiveness"
  | "adjustment";

export interface AwardInput {
  db?: any;
  householdId: string;
  userId: string;
  kind: LedgerKind;
  points: number;
  jobId?: string | null;
  reviewId?: string | null;
  cycle?: number;
  actorId?: string | null;
  source?: string | null;
  note?: string | null;
  now?: string;
}

export interface AwardResult {
  awarded: boolean;
  ledgerId: string | null;
  pointsAwarded: number;
}

const NO_AWARD: AwardResult = { awarded: false, ledgerId: null, pointsAwarded: 0 };

export async function awardPoints(input: AwardInput): Promise<AwardResult> {
  const rootDb = input.db ?? getDb();
  if (!rootDb) return NO_AWARD;

  const settings = await getHouseholdPointsSettings(input.householdId, rootDb);
  if (!settings.pointsEnabled) return NO_AWARD;

  // There is no cache to move for a person outside this household; writing the
  // ledger row anyway would break the sum invariant immediately.
  const member = await rootDb
    .prepare(`SELECT 1 FROM memberships WHERE user_id = ? AND household_id = ?`)
    .get(input.userId, input.householdId);
  if (!member) return NO_AWARD;

  const write = async (db: any): Promise<AwardResult> => {
    const ledgerId = `pl-${crypto.randomUUID()}`;
    const created = (await db
      .prepare(
        `INSERT INTO points_ledger
           (id, household_id, user_id, job_id, review_id, kind, points, cycle,
            actor_id, source, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING
         RETURNING id, points`,
      )
      .get(
        ledgerId,
        input.householdId,
        input.userId,
        input.jobId ?? null,
        input.reviewId ?? null,
        input.kind,
        input.points,
        input.cycle ?? 0,
        input.actorId ?? null,
        input.source ?? null,
        input.note ?? null,
        input.now ?? new Date().toISOString(),
      )) as any;

    // A unique conflict is a no-op on purpose: the award already exists, so the
    // cache must not move again.
    if (!created) return NO_AWARD;

    const moved = await db
      .prepare(
        `UPDATE memberships SET points_total = points_total + ?
          WHERE user_id = ? AND household_id = ?`,
      )
      .run(created.points, input.userId, input.householdId);
    if (moved.changes === 0) {
      throw new Error("awardPoints: membership vanished while awarding points");
    }

    return { awarded: true, ledgerId: created.id, pointsAwarded: created.points };
  };

  return input.db ? write(input.db) : withTx(write);
}
