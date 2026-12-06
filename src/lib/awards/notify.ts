/**
 * Seasons & awards plan S12: the two notification producers for a close.
 *
 * These are thin wrappers over `publishNotification()`: they name facts and an
 * audience, never copy, recipients or channels. The publisher never throws and
 * never joins a transaction, so a notification failure can never fail a close.
 * `ensureSeasonRoll()` calls `publishSeasonAwards()` after `closeSeason()`
 * returns (the transaction has committed) and before the next season opens
 * (N4). `closeSeason()` itself publishes nothing.
 */
import { publishNotification } from "@/lib/notifications/notify";
import type { ClosedSeasonCoupon, CloseSeasonResult } from "./close";

/** S12: tell every member the season ended (champion may be null). */
export async function publishSeasonClosed(result: CloseSeasonResult): Promise<void> {
  await publishNotification({
    householdId: result.householdId,
    type: "season_closed",
    payload: {
      periodId: result.periodId,
      seasonNumber: result.seasonIndex,
      startsOn: result.startsOn,
      endsOn: result.endsOn,
      championName: result.championName,
    },
    audience: { kind: "household" },
    dedupeKey: `season-closed-${result.periodId}`,
  });
}

/** S12: tell one recipient about one coupon they earned. */
export async function publishCouponAwarded(
  householdId: string,
  coupon: ClosedSeasonCoupon,
): Promise<void> {
  await publishNotification({
    householdId,
    type: "coupon_awarded",
    payload: {
      couponId: coupon.id,
      kind: coupon.kind,
      label: coupon.label,
    },
    audience: { kind: "user", userId: coupon.userId },
    dedupeKey: `coupon-${coupon.id}`,
  });
}

/** Publish the season closure first, then one event per issued coupon. */
export async function publishSeasonAwards(result: CloseSeasonResult): Promise<void> {
  await publishSeasonClosed(result);
  for (const coupon of result.coupons) {
    await publishCouponAwarded(result.householdId, coupon);
  }
}
