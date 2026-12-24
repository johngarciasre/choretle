/**
 * The points part of a member's profile (points-economy plan §7).
 *
 * The route does the SQL aggregation (so the totals cover the whole history, not
 * just the 50 rows it returns for display); this module normalises the rows and
 * derives the display flags. Kept pure so a node test can pin the edges: a
 * missing aggregate is zero, a negative balance is explicit, and a ledger row
 * that arrives with nulls still has the shape the page expects.
 */
import type { LedgerKind } from "./display";

export interface ProfileLedgerRow {
  id: string;
  kind: LedgerKind | string;
  points: number;
  cycle: number;
  source: string | null;
  note: string | null;
  createdAt: string | null;
  jobId: string | null;
  reviewId: string | null;
}

export interface ProfilePointsSummary {
  total: number;
  /** Points earned from assignment and verification fees (as the fee-payer). */
  helperEarnings: number;
  amnestyTotal: number;
  forgivenessTotal: number;
  /** Amnesty + forgiveness: every ledger row that explains a reduced debt. */
  forgivenTotal: number;
  negative: boolean;
  ledger: ProfileLedgerRow[];
}

export interface ProfilePointsInput {
  pointsTotal?: number | null;
  helperEarnings?: number | null;
  amnestyTotal?: number | null;
  forgivenessTotal?: number | null;
  ledger?: Array<Partial<ProfileLedgerRow> | null | undefined> | null;
}

function wholeNumber(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
}

/** True for the two kinds that refund debt (used to mark a row in the history). */
export function isForgivenessKind(kind: string | null | undefined): boolean {
  return kind === "amnesty" || kind === "forgiveness";
}

export function buildPointsSummary(input: ProfilePointsInput): ProfilePointsSummary {
  const total = wholeNumber(input.pointsTotal);
  const amnestyTotal = wholeNumber(input.amnestyTotal);
  const forgivenessTotal = wholeNumber(input.forgivenessTotal);

  const ledger = (input.ledger ?? [])
    .filter((row): row is Partial<ProfileLedgerRow> => Boolean(row))
    .map((row) => ({
      id: String(row.id ?? ""),
      kind: String(row.kind ?? ""),
      points: wholeNumber(row.points),
      cycle: wholeNumber(row.cycle),
      source: row.source ?? null,
      note: row.note ?? null,
      createdAt: row.createdAt ?? null,
      jobId: row.jobId ?? null,
      reviewId: row.reviewId ?? null,
    }));

  return {
    total,
    helperEarnings: wholeNumber(input.helperEarnings),
    amnestyTotal,
    forgivenessTotal,
    forgivenTotal: amnestyTotal + forgivenessTotal,
    negative: total < 0,
    ledger,
  };
}
