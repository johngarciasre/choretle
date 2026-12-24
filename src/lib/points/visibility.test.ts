import { describe, expect, it } from "vitest";
import { pointsVisibility } from "./visibility";

describe("pointsVisibility", () => {
  it("shows points, the leaderboard and competitive surfaces when both are on", () => {
    expect(pointsVisibility({ pointsEnabled: true, leaderboardEnabled: true })).toEqual({
      showPoints: true,
      showLeaderboard: true,
      showCompetitive: true,
    });
  });

  it("keeps points but hides the leaderboard and competitive surfaces when only the leaderboard is off", () => {
    expect(pointsVisibility({ pointsEnabled: true, leaderboardEnabled: false })).toEqual({
      showPoints: true,
      showLeaderboard: false,
      showCompetitive: false,
    });
  });

  it("hides everything when points are off (effective flags fold the leaderboard off)", () => {
    expect(pointsVisibility({ pointsEnabled: false, leaderboardEnabled: false })).toEqual({
      showPoints: false,
      showLeaderboard: false,
      showCompetitive: false,
    });
  });

  it("never shows a competitive surface while points are dark, even if a raw flag says otherwise", () => {
    const visibility = pointsVisibility({ pointsEnabled: false, leaderboardEnabled: true });
    expect(visibility.showCompetitive).toBe(false);
  });
});
