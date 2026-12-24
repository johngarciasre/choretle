/**
 * Soak: 30 minutes at 25 rps mixed, with a flat-memory assertion.
 *
 * The mixed iterations include `POST /api/auth/touch` (10%) and periodic
 * re-sign-in churn, so a 5-minute shared-session idle TTL cannot expire a VU.
 * A single sampler VU scrapes `/api/metrics` every 60s and compares RSS to a
 * baseline taken after two minutes of warm-up; it fails a `checks` threshold if
 * the process grows beyond baseline + 128 MiB + 25%. Prometheus/Grafana remain
 * the source of truth for the actual slope (this is a k6-side proxy).
 */
import { sleep, check } from "k6";
import { Trend } from "k6/metrics";
import {
  runMixedIteration,
  scrapeMetrics,
  residentMemoryBytes,
  SOAK_THRESHOLDS,
} from "./lib.js";

const RSS_MB = new Trend("choretle_process_rss_mb");
const WARMUP_SAMPLES = 2; // 0s and 60s are warm-up; baseline at 120s
const GROWTH_BYTES = 128 * 1024 * 1024;
const GROWTH_RATIO = 1.25;

const memoryState = { samples: 0, baseline: null };

export const options = {
  // k6 v2.4.0 resets each VU's cookie jar after every iteration by default.
  noCookiesReset: true,
  scenarios: {
    mixed: {
      executor: "constant-arrival-rate",
      rate: 25,
      timeUnit: "1s",
      duration: "30m",
      preAllocatedVUs: 60,
      maxVUs: 250,
      gracefulStop: "2m",
      exec: "mixed",
    },
    memory: {
      executor: "constant-vus",
      vus: 1,
      duration: "30m",
      gracefulStop: "30s",
      exec: "memory",
    },
  },
  thresholds: SOAK_THRESHOLDS,
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export function mixed() {
  runMixedIteration();
}

export function memory() {
  const res = scrapeMetrics();
  const rss = residentMemoryBytes(res.body);
  check(rss !== null, { "metrics exposition has process RSS": (present) => present === true });
  if (rss !== null) {
    RSS_MB.add(rss / (1024 * 1024));
    memoryState.samples += 1;
    if (memoryState.samples > WARMUP_SAMPLES) {
      if (memoryState.baseline === null) memoryState.baseline = rss;
      const limit = memoryState.baseline * GROWTH_RATIO + GROWTH_BYTES;
      check(rss, { "flat memory (RSS <= baseline + 128 MiB + 25%)": (value) => value <= limit });
    }
  }
  sleep(60);
}

export default mixed;
