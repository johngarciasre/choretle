/**
 * The database half of job pricing (points-economy plan §2.1, §6).
 *
 * Pure arithmetic lives in `./score`; this module only loads the household's
 * boost switch, each member's boost, and the per-(slate task, user) adjustments.
 * The caller decides how to combine them, and a pool job has no user whose boost
 * or adjustment could apply.
 */
import { getHouseholdPointsSettings } from "./settings";
import { resolveJobPoints } from "./score";

export interface PricingContext {
  boostEnabled: boolean;
  /** Membership boost percentage by user id. */
  boosts: Map<string, number>;
  /** Adjustment by `${slateTaskId}:${userId}`. */
  adjustments: Map<string, number>;
}

export type PricingFn = (
  slateTaskId: string,
  userId: string | null,
) => { adjustment: number; boostPct: number };

/** The one reading of a pricing context: a pool job has no person to price. */
export function pricingFor(context: PricingContext): PricingFn {
  return (slateTaskId, userId) => {
    if (!userId) return { adjustment: 0, boostPct: 0 };
    return {
      adjustment: context.adjustments.get(`${slateTaskId}:${userId}`) ?? 0,
      boostPct: context.boostEnabled ? context.boosts.get(userId) ?? 0 : 0,
    };
  };
}

export async function loadPricingContext(
  db: any,
  householdId: string,
  slateTaskIds: string[],
): Promise<PricingContext> {
  const settings = await getHouseholdPointsSettings(householdId, db);

  const boosts = new Map<string, number>();
  const members = (await db
    .prepare(`SELECT user_id, points_bonus_pct FROM memberships WHERE household_id = ?`)
    .all(householdId)) as any[];
  for (const row of members) {
    if (row?.user_id) boosts.set(row.user_id, row.points_bonus_pct ?? 0);
  }

  const adjustments = new Map<string, number>();
  if (slateTaskIds.length > 0) {
    const placeholders = slateTaskIds.map(() => "?").join(",");
    const rows = (await db
      .prepare(
        `SELECT slate_task_id, user_id, adjustment
           FROM slate_task_user_adjustments
          WHERE slate_task_id IN (${placeholders})`,
      )
      .all(...slateTaskIds)) as any[];
    for (const row of rows) {
      if (row?.slate_task_id && row?.user_id) {
        adjustments.set(`${row.slate_task_id}:${row.user_id}`, row.adjustment ?? 0);
      }
    }
  }

  return { boostEnabled: settings.boostEnabled, boosts, adjustments };
}

/** A priced snapshot for one person taking a job. */
export interface JobPrice {
  pointsBase: number;
  adjustment: number;
  boostPct: number;
  points: number;
}

/**
 * Price a job snapshot for the person taking it. The claim branch, a first
 * assignment and the pool submit auto-claim all need the same three numbers, so
 * the calculation lives here once.
 */
export async function priceForUser(
  db: any,
  householdId: string,
  job: { slate_task_id?: string | null; points_base?: number | null },
  userId: string,
): Promise<JobPrice> {
  const pricing = await loadPricingContext(
    db,
    householdId,
    job.slate_task_id ? [job.slate_task_id] : [],
  );
  const price = pricingFor(pricing)(job.slate_task_id ?? "", userId);
  const pointsBase = job.points_base ?? 0;
  return {
    pointsBase,
    adjustment: price.adjustment,
    boostPct: price.boostPct,
    points: resolveJobPoints(pointsBase, price.adjustment, price.boostPct),
  };
}
