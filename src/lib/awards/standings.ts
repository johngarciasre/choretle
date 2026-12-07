/**
 * Season standings reads (seasons & awards plan S3, S5, S10).
 *
 * S3: a live standing is the sum of `points_ledger` rows inside the open
 * period's inclusive local-day window — never `points_total`, which is a
 * lifetime cache. Tasks completed is the count of `work` rows in the same
 * window, so net and tasks can never describe different rows.
 *
 * S5: a closed season is history. The frozen `award_results` snapshot is the
 * only source for history and the ceremony; nothing here rewrites it. Later
 * ledger corrections land in the open season.
 *
 * Plain reads only: no writes, no transactions. `db` is optional so a caller
 * can reuse an existing connection.
 */
import { getDb, type Db } from "@/db";
import { suspendTenant } from "@/db/tenant";
import { addDaysToLocalDate, startOfLocalDay } from "@/lib/schedule";
import type { AwardPeriod } from "./close";

export interface StandingRow {
  userId: string;
  name: string;
  avatarUrl: string | null;
  role: string;
  netPoints: number;
  tasksCompleted: number;
  /** 1-based for live standings and podium rows; null for participation. */
  rank: number | null;
}

export interface SeasonSummary {
  id: string;
  seasonIndex: number;
  startsOn: string;
  endsOn: string;
  closedAt: string | null;
  championName: string | null;
  championAvatarUrl: string | null;
}

export interface LiveStandings {
  period: AwardPeriod;
  standings: StandingRow[];
}

export interface Ceremony {
  season: SeasonSummary;
  podium: StandingRow[];
  unicorn: StandingRow | null;
  participation: StandingRow[];
}

interface PeriodRow {
  id: string;
  season_index: number | string;
  starts_on: string;
  ends_on: string;
  closed_at?: string | Date | null;
  champion_name?: string | null;
  champion_avatar_url?: string | null;
}

interface StandingDbRow {
  user_id: string;
  name: string;
  avatar_url: string | null;
  role: string | null;
  net_points: number | string;
  tasks_completed: number | string;
  rank: number | string | null;
  award?: string;
}

/** Postgres `order by name` shape, applied in JS like `close.ts` does. */
function byName(a: { name: string }, b: { name: string }): number {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

/**
 * The S3 order: net descending, then completed tasks descending, then display
 * name ascending. Exported so live ranking and ceremony participation cannot
 * drift apart.
 */
export function compareStandings(a: StandingRow, b: StandingRow): number {
  return b.netPoints - a.netPoints || b.tasksCompleted - a.tasksCompleted || byName(a, b);
}

function isoString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function toStanding(row: StandingDbRow): StandingRow {
  return {
    userId: row.user_id,
    name: row.name,
    avatarUrl: row.avatar_url ?? null,
    role: row.role ?? "child",
    netPoints: Number(row.net_points),
    tasksCompleted: Number(row.tasks_completed),
    rank: row.rank === null || row.rank === undefined ? null : Number(row.rank),
  };
}

/** The inclusive local-day window as [start, endExclusive) instants. */
function windowInstants(period: { starts_on: string; ends_on: string }, tz: string): {
  startIso: string;
  endExclusiveIso: string;
} {
  return {
    startIso: startOfLocalDay(period.starts_on, tz).toISOString(),
    endExclusiveIso: startOfLocalDay(
      addDaysToLocalDate(period.ends_on, 1),
      tz,
    ).toISOString(),
  };
}

/**
 * The open season's live standings, or null when the household has no open
 * period. The ledger query mirrors `closeSeason` exactly (S3/S4), so what the
 * user sees today is what will be frozen tomorrow.
 */
export async function getLiveStandings(
  householdId: string,
  tz: string,
  db?: Db,
): Promise<LiveStandings | null> {
  const rawDb = db ?? getDb();

  const period = (await rawDb
    .prepare(
      `SELECT id, season_index, starts_on, ends_on
         FROM award_periods
        WHERE household_id = ? AND closed_at IS NULL
        ORDER BY season_index DESC
        LIMIT 1`,
    )
    .get(householdId)) as PeriodRow | undefined;
  if (!period) return null;

  const { startIso, endExclusiveIso } = windowInstants(period, tz);

  // One pass over memberships left-joined to the ledger. A member with no
  // activity is still in the standings at zero, exactly like the close
  // snapshot's participation rows.
  const rows = (await rawDb
    .prepare(
      `SELECT m.user_id,
              u.name,
              u.avatar_url,
              m.role,
              coalesce(sum(l.points), 0)::int AS net_points,
              coalesce(sum(CASE WHEN l.kind = 'work' THEN 1 ELSE 0 END), 0)::int
                AS tasks_completed
         FROM memberships m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN points_ledger l
           ON l.household_id = m.household_id
          AND l.user_id = m.user_id
          AND l.created_at >= ?
          AND l.created_at < ?
        WHERE m.household_id = ?
        GROUP BY m.user_id, u.name, u.avatar_url, m.role`,
    )
    .all(startIso, endExclusiveIso, householdId)) as StandingDbRow[];

  const standings = rows
    .map(toStanding)
    .sort(compareStandings)
    .map((row, index) => ({ ...row, rank: index + 1 }));

  return {
    period: {
      id: period.id,
      seasonIndex: Number(period.season_index),
      startsOn: period.starts_on,
      endsOn: period.ends_on,
    },
    standings,
  };
}

/**
 * Closed seasons, newest first, with the champion joined from the frozen
 * snapshot. A season with no champion row (an empty household) yields null.
 */
export async function getSeasonHistory(
  householdId: string,
  db?: Db,
): Promise<SeasonSummary[]> {
  const rawDb = db ?? getDb();

  const rows = (await rawDb
    .prepare(
      `SELECT p.id,
              p.season_index,
              p.starts_on,
              p.ends_on,
              p.closed_at,
              u.name AS champion_name,
              u.avatar_url AS champion_avatar_url
         FROM award_periods p
         LEFT JOIN award_results r
           ON r.period_id = p.id
          AND r.household_id = p.household_id
          AND r.award = 'champion'
         LEFT JOIN users u ON u.id = r.user_id
        WHERE p.household_id = ? AND p.closed_at IS NOT NULL
        ORDER BY p.season_index DESC`,
    )
    .all(householdId)) as PeriodRow[];

  return rows.map((row) => ({
    id: row.id,
    seasonIndex: Number(row.season_index),
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    closedAt: isoString(row.closed_at),
    championName: row.champion_name ?? null,
    championAvatarUrl: row.champion_avatar_url ?? null,
  }));
}

/**
 * One closed season's ceremony data. Null for an open, unknown or another
 * household's period (S5: only a frozen season has a ceremony).
 */
export async function getCeremony(
  householdId: string,
  periodId: string,
  db?: Db,
): Promise<Ceremony | null> {
  const rawDb = db ?? getDb();

  const period = (await rawDb
    .prepare(
      `SELECT id, season_index, starts_on, ends_on, closed_at
         FROM award_periods
        WHERE id = ? AND household_id = ? AND closed_at IS NOT NULL`,
    )
    .get(periodId, householdId)) as PeriodRow | undefined;
  if (!period) return null;

  // A departed member's `users` row is hidden from the tenant-scoped RLS policy
  // (it only exposes people who still have a membership), which would drop them
  // from the ceremony. The query already filters by household explicitly, so run
  // it as the owner: the frozen snapshot, not a live membership, decides who was
  // in the season.
  const rows = (await suspendTenant(() =>
    rawDb
      .prepare(
        `SELECT r.user_id,
                u.name,
                u.avatar_url,
                m.role,
                r.net_points,
                r.tasks_completed,
                r.rank,
                r.award
           FROM award_results r
           JOIN users u ON u.id = r.user_id
           LEFT JOIN memberships m
             ON m.household_id = r.household_id
            AND m.user_id = r.user_id
          WHERE r.period_id = ? AND r.household_id = ?`,
      )
      .all(periodId, householdId),
  )) as StandingDbRow[];

  const withAward = rows.map((row) => ({ ...toStanding(row), award: row.award ?? "" }));

  const podium = withAward
    .filter((row) => row.award === "champion" || row.award === "runner_up" || row.award === "third_place")
    .sort((a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER))
    .map(({ award: _award, ...row }) => row);

  const unicornRow = withAward.find((row) => row.award === "unicorn");
  const unicorn = unicornRow
    ? (({ award: _award, ...row }) => row)(unicornRow)
    : null;

  const participation = withAward
    .filter((row) => row.award === "participation")
    .map(({ award: _award, ...row }) => row)
    .sort(compareStandings);

  const champion = withAward.find((row) => row.award === "champion");

  return {
    season: {
      id: period.id,
      seasonIndex: Number(period.season_index),
      startsOn: period.starts_on,
      endsOn: period.ends_on,
      closedAt: isoString(period.closed_at),
      championName: champion?.name ?? null,
      championAvatarUrl: champion?.avatarUrl ?? null,
    },
    podium,
    unicorn,
    participation,
  };
}
