/**
 * Tick storm: force concurrent ticks while two app replicas race the units.
 *
 * Start the stack with `--scale app=2`, then run this once. The compose DNS
 * name `app` round-robins across replicas, so these VUs land on both. The k6
 * side only proves that every forced tick returned 200; the real proof is
 * `verify-tick-storm.mjs`, which reads the database afterwards and checks that
 * every household-day ran exactly once, no unit is left `running`, and a
 * 1000-household tick created **zero** new jobs (the seed already wrote today's
 * lists and D21 never tops one up).
 *
 * A tick of 1000 units can take minutes, hence the long request timeout.
 */
import { fail } from "k6";
import { forceTick, LOAD_THRESHOLDS } from "./lib.js";

export const options = {
  // One forced tick per VU; keeps the option consistent with the other scripts.
  noCookiesReset: true,
  scenarios: {
    storm: {
      executor: "per-vu-iterations",
      vus: 8,
      iterations: 1,
      maxDuration: "20m",
      gracefulStop: "1m",
    },
  },
  thresholds: LOAD_THRESHOLDS,
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export default function storm() {
  const res = forceTick();
  if (res.status !== 200) {
    fail(`forced tick returned ${res.status}: ${res.body}`);
  }
}
