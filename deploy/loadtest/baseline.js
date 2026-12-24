/**
 * Baseline: 10 rps mixed for two minutes.
 *
 * This is the calibration run. It records the floor that the milestone
 * thresholds were drafted against; do not tighten the asserts before the first
 * baseline has been written into docs/LOADTEST.md.
 */
import { runMixedIteration, BASELINE_THRESHOLDS } from "./lib.js";

export const options = {
  // k6 v2.4.0 resets each VU's cookie jar after every iteration by default.
  // The rig signs in once per VU and reuses that cookie, so keep the jar.
  noCookiesReset: true,
  scenarios: {
    mixed: {
      executor: "constant-arrival-rate",
      rate: 10,
      timeUnit: "1s",
      duration: "2m",
      preAllocatedVUs: 20,
      maxVUs: 100,
      gracefulStop: "30s",
    },
  },
  thresholds: BASELINE_THRESHOLDS,
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export default runMixedIteration;
