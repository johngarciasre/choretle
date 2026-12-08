/**
 * Spike: 200 rps for sixty seconds.
 *
 * Short enough that pool saturation, not memory, is the thing being observed.
 * Assert the error/5xx floor; read latency and pool-wait from Prometheus.
 */
import { runMixedIteration, LOAD_THRESHOLDS } from "./lib.js";

export const options = {
  // k6 v2.4.0 resets each VU's cookie jar after every iteration by default.
  noCookiesReset: true,
  scenarios: {
    mixed: {
      executor: "constant-arrival-rate",
      rate: 200,
      timeUnit: "1s",
      duration: "60s",
      preAllocatedVUs: 300,
      maxVUs: 1000,
      gracefulStop: "30s",
    },
  },
  thresholds: LOAD_THRESHOLDS,
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export default runMixedIteration;
