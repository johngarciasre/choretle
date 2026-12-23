/**
 * The leader-facing "Generate now" result line (dashboard).
 *
 * `POST /api/schedules/tick` returns the same `HouseholdDay` counts the timer
 * records, including `takeoversExpired`. Keeping the copy in a pure helper lets
 * the surface be asserted without rendering the whole dashboard.
 */

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function part(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

export function formatGenerateNowMessage(json: Record<string, unknown>): string {
  const created = count(json.jobsCreated);
  const parts = [part(created, "chore created", "chores created")];
  if (count(json.jobsLost)) parts.push(`${count(json.jobsLost)} retired`);
  if (count(json.jobsAutoDone)) parts.push(`${count(json.jobsAutoDone)} auto-approved`);
  if (count(json.takeoversExpired)) {
    parts.push(part(count(json.takeoversExpired), "takeover expired", "takeovers expired"));
  }
  return parts.join(" · ");
}
