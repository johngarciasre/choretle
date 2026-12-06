/**
 * Coupon reads and redemption (seasons & awards plan S9).
 *
 * `close.ts` is the only writer of new coupons; this module is the only reader
 * and the only thing that flips `used_at`. A coupon has no `created_at`, so the
 * wallet order is: unused first, then newest season, then label. No expiry —
 * `used_at is null` is the whole state.
 *
 * Redeeming and voiding are the same write: the holder says "I'm using it",
 * a leader says "mark it used on their behalf". Either way `used_by` records
 * who acted (S9), and the `used_at is null` predicate in the UPDATE keeps the
 * second call from overwriting the first.
 */
import { getDb, type Db } from "@/db";

export interface CouponRow {
  id: string;
  userId: string;
  kind: string;
  label: string;
  periodId: string | null;
  seasonIndex: number | null;
  usedAt: string | null;
  usedBy: string | null;
  usedByName: string | null;
}

export type RedeemCouponResult =
  | { status: "redeemed" }
  | { status: "already_used" }
  | { status: "missing" };

interface CouponDbRow {
  id: string;
  user_id: string;
  kind: string;
  label: string;
  period_id: string | null;
  season_index: number | string | null;
  used_at: string | Date | null;
  used_by: string | null;
  used_by_name: string | null;
}

function isoString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function toCoupon(row: CouponDbRow): CouponRow {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    label: row.label,
    periodId: row.period_id ?? null,
    seasonIndex:
      row.season_index === null || row.season_index === undefined
        ? null
        : Number(row.season_index),
    usedAt: isoString(row.used_at),
    usedBy: row.used_by ?? null,
    usedByName: row.used_by_name ?? null,
  };
}

const SELECT_COUPON = `SELECT c.id,
              c.user_id,
              c.kind,
              c.label,
              c.period_id,
              p.season_index,
              c.used_at,
              c.used_by,
              u.name AS used_by_name
         FROM coupons c
         LEFT JOIN award_periods p
           ON p.id = c.period_id
          AND p.household_id = c.household_id
         LEFT JOIN users u
           ON u.id = c.used_by`;

/** One member's wallet, unused first. */
export async function listCoupons(
  householdId: string,
  userId: string,
  db?: Db,
): Promise<CouponRow[]> {
  const rawDb = db ?? getDb();
  const rows = (await rawDb
    .prepare(
      `${SELECT_COUPON}
        WHERE c.household_id = ? AND c.user_id = ?
        ORDER BY (c.used_at IS NULL) DESC, p.season_index DESC, c.label`,
    )
    .all(householdId, userId)) as CouponDbRow[];
  return rows.map(toCoupon);
}

/** One coupon scoped to its household, or null when it does not exist there. */
export async function getCoupon(
  householdId: string,
  couponId: string,
  db?: Db,
): Promise<CouponRow | null> {
  const rawDb = db ?? getDb();
  const row = (await rawDb
    .prepare(`${SELECT_COUPON} WHERE c.household_id = ? AND c.id = ?`)
    .get(householdId, couponId)) as CouponDbRow | undefined;
  return row ? toCoupon(row) : null;
}

/**
 * Mark a coupon used by `actorUserId`. The existence read tells "missing" from
 * "already used"; the UPDATE's `used_at IS NULL` predicate makes the write
 * itself the race-safe lock.
 */
export async function redeemCoupon(
  householdId: string,
  couponId: string,
  actorUserId: string,
  db?: Db,
): Promise<RedeemCouponResult> {
  const rawDb = db ?? getDb();
  const coupon = await getCoupon(householdId, couponId, rawDb);
  if (!coupon) return { status: "missing" };
  if (coupon.usedAt !== null) return { status: "already_used" };

  const result = await rawDb
    .prepare(
      `UPDATE coupons
          SET used_at = ?, used_by = ?
        WHERE id = ? AND household_id = ? AND used_at IS NULL`,
    )
    .run(new Date().toISOString(), actorUserId, couponId, householdId);

  return result.rowCount > 0 ? { status: "redeemed" } : { status: "already_used" };
}
