/**
 * Amnesty and forgiveness (points-economy plan §2.4, §6).
 *
 * Both turn debt into a positive ledger row, then allocate that row against the
 * uncovered negative rows it is paying off. Amnesty stops at zero; forgiveness
 * may pass it and is gated by `full_forgiveness_enabled`. Neither can mint
 * points: the refund is always capped by uncovered debt.
 */
import { withTx } from "@/db";
import { awardPoints } from "./award";
import { allocateCoverageOldestFirst } from "./coverage";
import { getHouseholdPointsSettings } from "./settings";
import { kindsForType, type ForgivenessType } from "./ledger";
import { amnestyRefund, forgivenessRefund } from "./score";

export type { ForgivenessType } from "./ledger";

export interface ForgivePointsInput {
  householdId: string;
  userId: string;
  type: ForgivenessType;
  /** 0 = amnesty, -1 = full, positive = partial. */
  amount: number;
  actorId: string | null;
}

export interface ForgivePointsResult {
  applied: boolean;
  refund: number;
  balance: number;
  ledgerId: string | null;
  type: ForgivenessType;
  kind: "amnesty" | "forgiveness";
  reason?: "no_outstanding" | "full_forgiveness_disabled" | "not_member" | "points_disabled";
}

export async function forgivePoints(input: ForgivePointsInput): Promise<ForgivePointsResult> {
  return withTx(async (db): Promise<ForgivePointsResult> => {
    const kind = input.amount === 0 ? "amnesty" : "forgiveness";
    const no = (reason: ForgivePointsResult["reason"], balance = 0): ForgivePointsResult => ({
      applied: false,
      refund: 0,
      balance,
      ledgerId: null,
      type: input.type,
      kind,
      reason,
    });

    const member = (await db
      .prepare(
        `SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`,
      )
      .get(input.userId, input.householdId)) as any;
    if (!member) return no("not_member");
    const balance = member.points_total ?? 0;

    const settings = await getHouseholdPointsSettings(input.householdId, db);
    if (!settings.pointsEnabled) return no("points_disabled", balance);
    if (input.amount !== 0 && !settings.fullForgivenessEnabled) {
      return no("full_forgiveness_disabled", balance);
    }

    const kinds = kindsForType(input.type);
    const placeholders = kinds.map(() => "?").join(",");
    const outstandingRow = (await db
      .prepare(
        `SELECT coalesce(sum(abs(points) - covered_points), 0)::int AS outstanding
           FROM points_ledger
          WHERE household_id = ? AND user_id = ?
            AND points < 0 AND covered_points < abs(points)
            AND kind IN (${placeholders})`,
      )
      .get(input.householdId, input.userId, ...kinds)) as any;
    const outstanding = outstandingRow?.outstanding ?? 0;
    if (outstanding <= 0) return no("no_outstanding", balance);

    const refund = input.amount === 0
      ? amnestyRefund(outstanding, balance)
      : forgivenessRefund(outstanding, input.amount);

    if (refund <= 0) {
      return {
        applied: false,
        refund: 0,
        balance,
        ledgerId: null,
        type: input.type,
        kind,
      };
    }

    const award = await awardPoints({
      db,
      householdId: input.householdId,
      userId: input.userId,
      kind,
      points: refund,
      actorId: input.actorId,
      source: kind,
      note: kind === "amnesty"
        ? `Amnesty (${input.type ?? "all"}) by ${input.actorId ?? "system"}: debt wiped to zero`
        : `Forgiveness (${input.type ?? "all"}) by ${input.actorId ?? "system"}: ${refund} points`,
    });
    if (!award.awarded || !award.ledgerId) {
      throw new Error("forgiveness: the positive row could not be written");
    }

    const allocated = await allocateCoverageOldestFirst(db, {
      householdId: input.householdId,
      userId: input.userId,
      type: input.type,
      refund,
      byLedgerId: award.ledgerId,
      relation: kind,
    });
    if (allocated !== refund) {
      throw new Error("forgiveness: positive row does not equal the covered debt");
    }

    const after = (await db
      .prepare(
        `SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`,
      )
      .get(input.userId, input.householdId)) as any;

    return {
      applied: true,
      refund,
      balance: after?.points_total ?? balance + refund,
      ledgerId: award.ledgerId,
      type: input.type,
      kind,
    };
  });
}
