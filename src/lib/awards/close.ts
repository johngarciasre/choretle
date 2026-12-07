/**
 * Season open/close — the single writer for `award_periods`, `award_results`
 * and `coupons` (seasons & awards plan §3, S2–S7, S9).
 *
 * Two entry points matter to the tick:
 *
 *   ensureOpenSeason  the lazy first season, and the recovery path for "a close
 *                     committed but opening the next season did not".
 *   ensureSeasonRoll  the tick's call: ensure a season exists, close the one
 *                     whose inclusive `ends_on` is strictly before today, then
 *                     chain the next.
 *
 * `closeSeason` is the only thing that writes a snapshot. Every write it makes
 * happens inside one `withTx`, and the `closed_at is null` predicate on the
 * period is the idempotency lock: a retried tick sees zero rows changed and
 * does nothing.
 *
 * Window discipline (AGENTS.md): a season's local day keys are materialised
 * with `startOfLocalDay`, never `::date` and never `+24h`.
 */
import { withTx, type Db } from "@/db";
import { getStoredHouseholdPointsSettings } from "@/lib/points/settings";
import { addDaysToLocalDate, startOfLocalDay } from "@/lib/schedule";
import { seasonWindow } from "./seasons";
import { publishSeasonAwards } from "./notify";

export interface AwardPeriod {
  id: string;
  seasonIndex: number;
  startsOn: string;
  endsOn: string;
}

export interface ClosedSeasonCoupon {
  id: string;
  userId: string;
  kind: "unicorn_time" | "leader_appreciation";
  label: string;
}

export interface CloseSeasonResult {
  householdId: string;
  periodId: string;
  seasonIndex: number;
  startsOn: string;
  endsOn: string;
  championName: string | null;
  resultRows: number;
  couponRows: number;
  coupons: ClosedSeasonCoupon[];
}

export interface SeasonRoll {
  closed: CloseSeasonResult | null;
  open: AwardPeriod | null;
}

interface PeriodRow {
  id: string;
  season_index: number | string;
  starts_on: string;
  ends_on: string;
}

interface SnapshotRow {
  userId: string;
  name: string;
  role: string;
  netPoints: number;
  tasksCompleted: number;
  managementPoints: number;
}

const PODIUM = ["champion", "runner_up", "third_place"] as const;

function asPeriod(row: PeriodRow): AwardPeriod {
  return {
    id: row.id,
    seasonIndex: Number(row.season_index),
    startsOn: row.starts_on,
    endsOn: row.ends_on,
  };
}

/** Postgres `order by name` in this ASCII-data world, applied in JS. */
function byName(a: { name: string }, b: { name: string }): number {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

/**
 * Ensure the household has exactly one open season.
 *
 * Lazy first season: no history at all → season 1 starts today.
 * Recovery: history but no open period (a close committed, opening failed, or
 * a retried tick) → chain `max(season_index) + 1` from the last period's
 * inclusive end. Never insert season 1 when history exists; that would hit the
 * unique `(household_id, season_index)` key.
 *
 * `db` lets a caller reuse an open transaction; otherwise the check-and-insert
 * runs in its own.
 */
export async function ensureOpenSeason(
  householdId: string,
  tz: string,
  todayKey: string,
  db?: Db,
): Promise<AwardPeriod | null> {
  const work = async (connection: Db) => {
    const settings = await getStoredHouseholdPointsSettings(householdId, connection);
    if (!settings.awardsEnabled) return null;

    const open = (await connection
      .prepare(
        `SELECT id, season_index, starts_on, ends_on
           FROM award_periods
          WHERE household_id = ? AND closed_at IS NULL
          ORDER BY season_index DESC
          LIMIT 1`,
      )
      .get(householdId)) as PeriodRow | undefined;
    if (open) return asPeriod(open);

    const last = (await connection
      .prepare(
        `SELECT season_index, ends_on
           FROM award_periods
          WHERE household_id = ?
          ORDER BY season_index DESC
          LIMIT 1`,
      )
      .get(householdId)) as { season_index: number | string; ends_on: string } | undefined;

    const seasonIndex = last ? Number(last.season_index) + 1 : 1;
    const startsOn = last ? addDaysToLocalDate(last.ends_on, 1) : todayKey;
    const endsOn = seasonWindow(startsOn, settings.seasonLengthWeeks, tz).ends_on;

    await connection
      .prepare(
        `INSERT INTO award_periods (id, household_id, season_index, starts_on, ends_on)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (household_id, season_index) DO NOTHING`,
      )
      .run(`ap-${crypto.randomUUID()}`, householdId, seasonIndex, startsOn, endsOn);

    const created = (await connection
      .prepare(
        `SELECT id, season_index, starts_on, ends_on
           FROM award_periods
          WHERE household_id = ? AND closed_at IS NULL
          ORDER BY season_index DESC
          LIMIT 1`,
      )
      .get(householdId)) as PeriodRow | undefined;
    return created ? asPeriod(created) : null;
  };

  return db ? work(db) : withTx(work);
}

/**
 * The tick entry point.
 *
 * Awards off is a genuine no-op: no period is created, nothing is closed and no
 * coupon is issued. Otherwise ensure a season exists, close it if its inclusive
 * end is strictly before `todayKey`, then chain exactly one next season. A long
 * outage is caught up one boundary at a time by later ticks, by design.
 */
export async function ensureSeasonRoll(
  householdId: string,
  tz: string,
  todayKey: string,
): Promise<SeasonRoll> {
  const settings = await getStoredHouseholdPointsSettings(householdId);
  if (!settings.awardsEnabled) return { closed: null, open: null };

  const period = await ensureOpenSeason(householdId, tz, todayKey);
  if (!period) return { closed: null, open: null };

  if (period.endsOn >= todayKey) return { closed: null, open: period };

  const closed = await closeSeason(period.id, tz);
  // S12/N4: publish after the close transaction committed, before the next
  // season opens. The publisher never throws and never joins a transaction.
  if (closed) await publishSeasonAwards(closed);
  // `closed` is null only when a previous tick already closed it; the recovery
  // path then chains the next season from history.
  const open = await ensureOpenSeason(householdId, tz, todayKey);
  return { closed, open };
}

/**
 * Close one season: freeze the snapshot, rank and award it, issue coupons.
 *
 * Returns null when the period was already closed (or is gone), so a retried
 * tick is a no-op. All writes share one transaction — a half-written close must
 * not be possible.
 */
export async function closeSeason(
  periodId: string,
  tz: string,
): Promise<CloseSeasonResult | null> {
  return withTx(async (db) => {
    const closed = await db
      .prepare(`UPDATE award_periods SET closed_at = now() WHERE id = ? AND closed_at IS NULL`)
      .run(periodId);
    if (closed.rowCount === 0) return null;

    const period = (await db
      .prepare(
        `SELECT household_id, season_index, starts_on, ends_on
           FROM award_periods WHERE id = ?`,
      )
      .get(periodId)) as
      | { household_id: string; season_index: number | string; starts_on: string; ends_on: string }
      | undefined;
    if (!period) return null;

    const householdId = period.household_id;
    const startIso = startOfLocalDay(period.starts_on, tz).toISOString();
    const endExclusiveIso = startOfLocalDay(
      addDaysToLocalDate(period.ends_on, 1),
      tz,
    ).toISOString();

    // One pass over active memberships (existence is the only status there is)
    // left-joined to the ledger, so a member with no activity still gets a
    // participation row. `tasks_completed` counts `work` rows only — reversals
    // are money back, not a second completed task (S4).
    const rows = (await db
      .prepare(
        `SELECT m.user_id,
                u.name,
                m.role,
                coalesce(sum(l.points), 0)::int AS net_points,
                coalesce(sum(CASE WHEN l.kind = 'work' THEN 1 ELSE 0 END), 0)::int
                  AS tasks_completed,
                coalesce(sum(CASE WHEN l.kind IN ('assignment', 'verification')
                                   THEN l.points ELSE 0 END), 0)::int AS management_points
           FROM memberships m
           JOIN users u ON u.id = m.user_id
           LEFT JOIN points_ledger l
             ON l.household_id = m.household_id
            AND l.user_id = m.user_id
            AND l.created_at >= ?
            AND l.created_at < ?
          WHERE m.household_id = ?
          GROUP BY m.user_id, u.name, m.role`,
      )
      .all(startIso, endExclusiveIso, householdId)) as Array<{
      user_id: string;
      name: string;
      role: string;
      net_points: number;
      tasks_completed: number;
      management_points: number;
    }>;

    const snapshot: SnapshotRow[] = rows.map((row) => ({
      userId: row.user_id,
      name: row.name,
      role: row.role,
      netPoints: Number(row.net_points),
      tasksCompleted: Number(row.tasks_completed),
      managementPoints: Number(row.management_points),
    }));

    const ranked = [...snapshot].sort(
      (a, b) =>
        b.netPoints - a.netPoints || b.tasksCompleted - a.tasksCompleted || byName(a, b),
    );

    const settings = await getStoredHouseholdPointsSettings(householdId, db);

    // Unicorn: the parent with the most management points, no minimum
    // threshold, one winner. A tie falls back to the S3 standing order.
    let unicorn: SnapshotRow | null = null;
    if (settings.unicornEnabled) {
      const rankIndex = new Map(ranked.map((member, index) => [member.userId, index]));
      const parents = ranked.filter((member) => member.role === "parent");
      if (parents.length > 0) {
        unicorn = [...parents].sort(
          (a, b) =>
            b.managementPoints - a.managementPoints ||
            (rankIndex.get(a.userId) ?? 0) - (rankIndex.get(b.userId) ?? 0),
        )[0];
      }
    }

    const awardRows: Array<{
      id: string;
      userId: string;
      netPoints: number;
      tasksCompleted: number;
      rank: number | null;
      award: string;
    }> = [];

    for (const member of ranked) {
      awardRows.push({
        id: `ar-${crypto.randomUUID()}`,
        userId: member.userId,
        netPoints: member.netPoints,
        tasksCompleted: member.tasksCompleted,
        rank: null,
        award: "participation",
      });
    }
    ranked.slice(0, PODIUM.length).forEach((member, index) => {
      awardRows.push({
        id: `ar-${crypto.randomUUID()}`,
        userId: member.userId,
        netPoints: member.netPoints,
        tasksCompleted: member.tasksCompleted,
        rank: index + 1,
        award: PODIUM[index],
      });
    });
    if (unicorn) {
      awardRows.push({
        id: `ar-${crypto.randomUUID()}`,
        userId: unicorn.userId,
        netPoints: unicorn.netPoints,
        tasksCompleted: unicorn.tasksCompleted,
        rank: null,
        award: "unicorn",
      });
    }

    for (const row of awardRows) {
      await db
        .prepare(
          `INSERT INTO award_results
             (id, period_id, household_id, user_id, net_points, tasks_completed, rank, award)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.id,
          periodId,
          householdId,
          row.userId,
          row.netPoints,
          row.tasksCompleted,
          row.rank,
          row.award,
        );
    }

    let couponRows = 0;
    const coupons: ClosedSeasonCoupon[] = [];
    const issueCoupon = async (
      userId: string,
      kind: ClosedSeasonCoupon["kind"],
      label: string,
    ): Promise<void> => {
      const id = `cp-${crypto.randomUUID()}`;
      await db
        .prepare(
          `INSERT INTO coupons (id, household_id, user_id, period_id, kind, label)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(id, householdId, userId, periodId, kind, label);
      coupons.push({ id, userId, kind, label });
      couponRows += 1;
    };

    if (settings.couponsEnabled) {
      if (unicorn) {
        await issueCoupon(unicorn.userId, "unicorn_time", "30-minute Unicorn Time");
      }

      // Leader appreciation: one coupon per five assignment *actions* whose
      // assigner (`jobs.assigned_by`) is a parent. The source is
      // `assignment_events`, written by the `jobs` trigger at assignment time,
      // never the points ledger: a ledger `assignment` fee is configurable
      // (`fees_enabled`) and a tournament coupon must not depend on it.
      // Self-assignments record the same user on both sides and count; each
      // reassignment and takeover claim is its own action (one event).
      const tally = (await db
        .prepare(
          `SELECT e.assigned_by AS user_id, count(*)::int AS n
             FROM assignment_events e
             JOIN memberships m
               ON m.household_id = e.household_id
              AND m.user_id = e.assigned_by
              AND m.role = 'parent'
            WHERE e.household_id = ?
              AND e.created_at >= ?
              AND e.created_at < ?
            GROUP BY e.assigned_by`,
        )
        .all(householdId, startIso, endExclusiveIso)) as { user_id: string; n: number }[];

      for (const row of tally) {
        const earned = Math.floor(Number(row.n) / 5);
        for (let i = 0; i < earned; i += 1) {
          await issueCoupon(
            row.user_id,
            "leader_appreciation",
            "30-minute Leader Appreciation",
          );
        }
      }
    }

    return {
      householdId,
      periodId,
      seasonIndex: Number(period.season_index),
      startsOn: period.starts_on,
      endsOn: period.ends_on,
      championName: ranked[0]?.name ?? null,
      resultRows: awardRows.length,
      couponRows,
      coupons,
    };
  });
}
