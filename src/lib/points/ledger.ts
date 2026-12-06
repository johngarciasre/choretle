/**
 * Negative-balance categories (points-economy plan §2.4).
 *
 * The ledger kind is the storage vocabulary; the plan's switch and amnesty
 * vocabulary is `lost` / `undos` / all. One mapping lives here so the award
 * helper, coverage allocation and the forgiveness endpoint cannot disagree.
 */
import type { LedgerKind } from "./award";
import type { HouseholdPointsSettings } from "./settings";

export type NegativeCategory = "lost" | "undos";
export type ForgivenessType = NegativeCategory | null;

const LOST_KINDS: LedgerKind[] = ["loss_penalty"];
const UNDOS_KINDS: LedgerKind[] = [
  "uncompletion_worker_penalty",
  "uncompletion_verifier_penalty",
  "work_reversal",
  "assignment_reversal",
  "verification_reversal",
];

export function categoryForNegativeKind(kind: LedgerKind | string): NegativeCategory | null {
  if (LOST_KINDS.includes(kind as LedgerKind)) return "lost";
  if (UNDOS_KINDS.includes(kind as LedgerKind)) return "undos";
  return null;
}

/** All six negative kinds for `null`; otherwise the category's kinds. */
export function kindsForType(type: ForgivenessType): LedgerKind[] {
  if (type === "lost") return [...LOST_KINDS];
  if (type === "undos") return [...UNDOS_KINDS];
  return [...LOST_KINDS, ...UNDOS_KINDS];
}

/** The parent switch disables both; each sub-switch disables its category. */
export function negativeSourceAllowed(
  settings: HouseholdPointsSettings,
  category: NegativeCategory,
): boolean {
  if (!settings.negativeBalanceEnabled) return false;
  return category === "lost" ? settings.negativeFromLost : settings.negativeFromUndos;
}
