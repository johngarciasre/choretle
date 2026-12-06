/**
 * The one rule every surface uses to decide what to show (P4b-iii).
 *
 * `getHouseholdPointsSettings` already folds `leaderboardEnabled` to false when
 * points are off, so callers normally pass effective values. The helper still
 * derives `showCompetitive` from both flags, so a stale raw pair can never show
 * a competitive surface while points are dark.
 */
export interface PointsVisibility {
  /** Points numbers and badges may render. */
  showPoints: boolean;
  /** The leaderboard and ranked surfaces may render. */
  showLeaderboard: boolean;
  /** Medals, award chips and ranks may render (needs both switches). */
  showCompetitive: boolean;
}

export function pointsVisibility({
  pointsEnabled,
  leaderboardEnabled,
}: {
  pointsEnabled: boolean;
  leaderboardEnabled: boolean;
}): PointsVisibility {
  const showPoints = Boolean(pointsEnabled);
  const showLeaderboard = Boolean(leaderboardEnabled);
  return {
    showPoints,
    showLeaderboard,
    showCompetitive: showLeaderboard && showPoints,
  };
}
