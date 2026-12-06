/**
 * Optional points at the API boundary (points-economy plan §2.1).
 *
 * Blank means "no default" and `0` means an explicit zero, so a missing or null
 * value must stay distinct from zero all the way into the column. A numeric
 * string is accepted because HTML number inputs have historically sent one, and
 * the stored value is always a truncated integer.
 */
export function normalizePointValue(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const number = Number(value);
    return Number.isFinite(number) ? Math.trunc(number) : null;
  }
  return null;
}

/** True when the request body carried a `points` key at all, including `null`. */
export function hasOwnPoints(body: Record<string, unknown>): boolean {
  return Object.prototype.hasOwnProperty.call(body, "points");
}
