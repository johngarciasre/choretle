/**
 * Milestone: ramp to 50 rps sustained mixed traffic (plan §6 / O13).
 *
 * Mixed distribution (lib.js): kid board reads 60%, completions 15%, leader
 * reads 10%, auth touch 10%, PIN sign-in churn 5%. The bell poll runs as its
 * own per-VU 60s-cadence scenario. Each VU signs in once through
 * `POST /api/auth/kid` and keeps the cookie jar.
 */
import { sleep } from "k6";
import { runMixedIteration, pollBell, ensureSignedIn, stateForVU, MILESTONE_THRESHOLDS } from "./lib.js";

const DURATION = "8m30s";

export const options = {
  // k6 v2.4.0 resets each VU's cookie jar after every iteration by default.
  noCookiesReset: true,
  scenarios: {
    mixed: {
      executor: "ramping-arrival-rate",
      startRate: 10,
      timeUnit: "1s",
      stages: [
        { target: 10, duration: "1m" },
        { target: 50, duration: "2m" },
        { target: 50, duration: "5m" },
        { target: 0, duration: "30s" },
      ],
      preAllocatedVUs: 100,
      maxVUs: 500,
      gracefulStop: "1m",
      exec: "mixed",
    },
    bell: {
      executor: "constant-vus",
      vus: 20,
      duration: DURATION,
      gracefulStop: "30s",
      exec: "bell",
    },
  },
  thresholds: MILESTONE_THRESHOLDS,
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export function mixed() {
  runMixedIteration();
}

export function bell() {
  const state = stateForVU();
  ensureSignedIn(state);
  pollBell();
  sleep(60);
}

export default mixed;
