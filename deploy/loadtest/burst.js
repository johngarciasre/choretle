/**
 * Burst: 100 rps for five minutes.
 *
 * The request mix is the same as the milestone. Latency is reported but only
 * the error/5xx floor is asserted: a burst is allowed to be slower, not to
 * fail. The tick is not part of this run — use tick-storm.js for that.
 */
import { runMixedIteration, LOAD_THRESHOLDS } from "./lib.js";

export const options = {
  // k6 v2.4.0 resets each VU's cookie jar after every iteration by default.
  noCookiesReset: true,
  scenarios: {
    mixed: {
      executor: "constant-arrival-rate",
      rate: 100,
      timeUnit: "1s",
      duration: "5m",
      preAllocatedVUs: 200,
      maxVUs: 1000,
      gracefulStop: "1m",
    },
  },
  thresholds: LOAD_THRESHOLDS,
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export default runMixedIteration;
