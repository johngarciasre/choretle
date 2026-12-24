// ─── Assignment modes (D19) ──────────────────────────────────────────
//
// How a slate hands out its work. One mode per slate — a household that wants
// both uses two slates, which is consistent with recurrence being a slate-level
// concept (D15). Pure and client-safe: the API validates with it and the slate
// editor renders it.

export type AssignmentMode = "rotate" | "all" | "pool";

export const ASSIGNMENT_MODES: Array<{
  value: AssignmentMode;
  label: string;
  description: string;
}> = [
  {
    value: "rotate",
    label: "One person per day, rotating",
    description: "The rotation board decides whose turn it is.",
  },
  {
    value: "all",
    label: "Everyone gets their own copy",
    description: "Every person on the rotation gets the same chore.",
  },
  {
    value: "pool",
    label: "Unassigned — first to claim",
    description: "One job nobody owns yet; whoever grabs it keeps it.",
  },
];

/** Defaults to `rotate`; anything unrecognised is refused by the column's check. */
export function normaliseAssignmentMode(value: unknown): AssignmentMode {
  return value === "all" || value === "pool" ? value : "rotate";
}

/** Plain-language label for a mode, for badges and summaries. */
export function assignmentModeLabel(mode: string | null | undefined): string {
  return ASSIGNMENT_MODES.find((m) => m.value === normaliseAssignmentMode(mode))?.label
    ?? ASSIGNMENT_MODES[0].label;
}
