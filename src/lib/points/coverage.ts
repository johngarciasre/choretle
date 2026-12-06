/**
 * Coverage allocation (points-economy plan §2.4).
 *
 * Amnesty and forgiveness do not delete a debit; they allocate against it. Each
 * negative row records how much a positive amnesty/forgiveness row covered, so a
 * second action sees only what is still uncovered and can never refund twice.
 */
import { kindsForType, type ForgivenessType } from "./ledger";

export interface AllocateCoverageInput {
  householdId: string;
  userId: string;
  type: ForgivenessType;
  refund: number;
  byLedgerId: string;
  /**
   * The coverer's kind, recorded on every link. Amnesty and forgiveness are
   * one-to-many, so the row links are the history; `previous_transaction_id`
   * stays NULL rather than naming one of several debits.
   */
  relation: "amnesty" | "forgiveness";
}

/**
 * Allocate `refund` across the type's uncovered negative rows, oldest first.
 * Returns the allocated total; throws rather than leave a positive row partly
 * unbacked by debt.
 */
export async function allocateCoverageOldestFirst(
  db: any,
  { householdId, userId, type, refund, byLedgerId, relation }: AllocateCoverageInput,
): Promise<number> {
  if (refund <= 0) return 0;

  const kinds = kindsForType(type);
  const placeholders = kinds.map(() => "?").join(",");
  const rows = (await db
    .prepare(
      `SELECT id, points, covered_points FROM points_ledger
        WHERE household_id = ? AND user_id = ?
          AND points < 0
          AND covered_points < abs(points)
          AND kind IN (${placeholders})
        ORDER BY created_at, id`,
    )
    .all(householdId, userId, ...kinds)) as any[];

  let remaining = refund;
  let allocated = 0;
  for (const row of rows) {
    if (remaining <= 0) break;
    const uncovered = Math.abs(row.points) - (row.covered_points ?? 0);
    const take = Math.min(uncovered, remaining);
    if (take <= 0) continue;

    const result = await db
      .prepare(
        `UPDATE points_ledger
            SET covered_points = covered_points + ?, covered_by = ?
          WHERE id = ? AND covered_points + ? <= abs(points)`,
      )
      .run(take, byLedgerId, row.id, take);
    if (result.changes === 0) {
      throw new Error("coverage: row could not take the allocation");
    }
    await db
      .prepare(
        `INSERT INTO points_ledger_links (from_id, to_id, relation)
         VALUES (?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(byLedgerId, row.id, relation);
    remaining -= take;
    allocated += take;
  }

  if (allocated !== refund) {
    throw new Error(
      `coverage: allocated ${allocated} of ${refund}; a forgiveness row must be backed by debt`,
    );
  }
  return allocated;
}

/** Cover one specific negative row (the automatic new-row-only case).
 *
 * No link row is written: the automatic forgiveness already carries the debit
 * in `previous_transaction_id`, which is the single backref.
 */
export async function allocateCoverageToRow(
  db: any,
  rowId: string,
  refund: number,
  byLedgerId: string,
): Promise<number> {
  if (refund <= 0) return 0;

  const result = await db
    .prepare(
      `UPDATE points_ledger
          SET covered_points = covered_points + ?, covered_by = ?
        WHERE id = ? AND covered_points + ? <= abs(points)`,
    )
    .run(refund, byLedgerId, rowId, refund);
  if (result.changes === 0) {
    throw new Error("coverage: refund exceeds the row's uncovered amount");
  }
  return refund;
}
