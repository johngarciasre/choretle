/**
 * Prometheus metrics (P3, O6–O9).
 *
 * Everything here writes to a **dedicated** `Registry`, never prom-client's
 * global one: vitest runs several files in one process, and a leaked global
 * series would bleed between them (and PGlite tests would pay for it).
 *
 * Two rules the rest of the code relies on:
 *   - **No import-time side effects.** Importing this module registers the
 *     instruments but starts no default/process collection. `collectProcessMetrics()`
 *     is the only thing that does, and `register()` calls it behind the nodejs guard.
 *   - **Emission never throws.** Every metric call is wrapped in `safe()`, because
 *     observability must never fail a request.
 */
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from "prom-client";
import type { NextRequest } from "next/server";

export type DbOp = "tenant" | "owner" | "tx";

/** Dedicated registry — never the global one (O6). */
export const registry = new Registry();

/** Metric emission must never throw. */
function safe(fn: () => void): void {
  try {
    fn();
  } catch {
    // Observability must not fail the work it observes.
  }
}

/** ~5ms to 10s, per O9. */
const HTTP_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
/** A single statement, or a whole tenant transaction; same envelope. */
const DB_BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
/** A tick runs over every household; allow minutes. */
const TICK_BUCKETS = [0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600];

export const httpRequests = new Counter({
  name: "choretle_http_requests_total",
  help: "Total HTTP requests handled, by route label, method and status code.",
  labelNames: ["route", "method", "code"],
  registers: [registry],
});

export const httpRequestDuration = new Histogram({
  name: "choretle_http_request_duration_seconds",
  help: "HTTP request duration in seconds, by route label and method.",
  labelNames: ["route", "method"],
  buckets: HTTP_BUCKETS,
  registers: [registry],
});

export const dbQueryDuration = new Histogram({
  name: "choretle_db_query_duration_seconds",
  help: "Database operation duration in seconds, by op (tenant|owner|tx).",
  labelNames: ["op"],
  buckets: DB_BUCKETS,
  registers: [registry],
});

export const tickDuration = new Histogram({
  name: "choretle_tick_duration_seconds",
  help: "Scheduler tick duration in seconds.",
  buckets: TICK_BUCKETS,
  registers: [registry],
});

export const tickUnits = new Counter({
  name: "choretle_tick_units_total",
  help: "Scheduler units processed, by outcome (done|failed|skipped).",
  labelNames: ["outcome"],
  registers: [registry],
});

export const tickJobs = new Counter({
  name: "choretle_tick_jobs_total",
  help: "Jobs affected by the scheduler, by outcome (created|lost|auto_done|takeovers_expired).",
  labelNames: ["outcome"],
  registers: [registry],
});

export const tickInFlight = new Gauge({
  name: "choretle_tick_in_flight",
  help: "Scheduler ticks currently running.",
  registers: [registry],
});

// ─── Pool gauges (pg only) ──────────────────────────────────────────────────

interface PoolLike {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
}

let poolGaugesRegistered = false;

/**
 * Register the pg pool gauges against a live `pg.Pool`. Called from
 * `connectViaPg` only, so PGlite never sees them. The collect callbacks read the
 * pool at scrape time — no polling.
 */
export function registerPoolGauges(pool: PoolLike): void {
  if (poolGaugesRegistered) return;
  poolGaugesRegistered = true;
  safe(() => {
    new Gauge({
      name: "choretle_db_pool_total",
      help: "Total clients in the pg pool.",
      registers: [registry],
      collect() {
        try {
          this.set(pool.totalCount);
        } catch {
          // Scrape must not throw.
        }
      },
    });
  });
  safe(() => {
    new Gauge({
      name: "choretle_db_pool_idle",
      help: "Idle clients in the pg pool.",
      registers: [registry],
      collect() {
        try {
          this.set(pool.idleCount);
        } catch {
          // Scrape must not throw.
        }
      },
    });
  });
  safe(() => {
    new Gauge({
      name: "choretle_db_pool_waiting",
      help: "Requests waiting for a pg pool client.",
      registers: [registry],
      collect() {
        try {
          this.set(pool.waitingCount);
        } catch {
          // Scrape must not throw.
        }
      },
    });
  });
}

// ─── HTTP ──────────────────────────────────────────────────────────────────

type Handler<C> = (request: NextRequest, context: C) => Promise<Response> | Response;

/**
 * Wrap a route export so its whole handler — auth included when composed
 * outside `withTenant` — is timed and counted.
 *
 * `label` is the frozen route label (`"GET /api/dashboard"`), never the request
 * pathname: dynamic segments would explode the label space (O7).
 */
export function withRoute<C>(label: string, handler: Handler<C>): Handler<C> {
  return async (request, context) => {
    const method = request.method;
    const start = performance.now();
    let response: Response | undefined;
    try {
      response = await handler(request, context);
      return response;
    } finally {
      const seconds = (performance.now() - start) / 1000;
      safe(() => httpRequestDuration.observe({ route: label, method }, seconds));
      // A thrown handler records a 500-class request; the error itself rethrows.
      const code = response ? String(response.status) : "500";
      safe(() => httpRequests.inc({ route: label, method, code }));
    }
  };
}

// ─── Database ──────────────────────────────────────────────────────────────

/**
 * Time one driver operation. Called at driver construction so both drivers —
 * and `withTx`'s bound `txQuery` — are measured identically; errors propagate
 * unchanged and the observation happens on the way out.
 */
export async function timeQuery<T>(op: DbOp, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    const seconds = (performance.now() - start) / 1000;
    safe(() => dbQueryDuration.observe({ op }, seconds));
  }
}

// ─── Tick ──────────────────────────────────────────────────────────────────

/** Record a tick's duration only (the throwing path still ran). */
export function recordTickDuration(durationSeconds: number): void {
  safe(() => tickDuration.observe(durationSeconds));
}

interface TickCounts {
  unitsDone: number;
  unitsFailed: number;
  unitsSkipped: number;
  jobsCreated: number;
  jobsLost: number;
  jobsAutoDone: number;
  takeoversExpired: number;
}

/**
 * Record a successful tick: duration plus every outcome count. `outcome` labels
 * are the O9 vocabulary, verbatim.
 */
export function recordTick(result: TickCounts, durationSeconds: number): void {
  recordTickDuration(durationSeconds);
  safe(() => tickUnits.inc({ outcome: "done" }, result.unitsDone));
  safe(() => tickUnits.inc({ outcome: "failed" }, result.unitsFailed));
  safe(() => tickUnits.inc({ outcome: "skipped" }, result.unitsSkipped));
  safe(() => tickJobs.inc({ outcome: "created" }, result.jobsCreated));
  safe(() => tickJobs.inc({ outcome: "lost" }, result.jobsLost));
  safe(() => tickJobs.inc({ outcome: "auto_done" }, result.jobsAutoDone));
  safe(() => tickJobs.inc({ outcome: "takeovers_expired" }, result.takeoversExpired));
}

/** In-flight tick helpers, for `runTick`'s enter/finally pair. */
export function tickStarted(): void {
  safe(() => tickInFlight.inc());
}

export function tickFinished(): void {
  safe(() => tickInFlight.dec());
}

// ─── Process defaults / exposition ─────────────────────────────────────────

let processMetricsCollected = false;

/**
 * Idempotent: `register()` may run again under HMR.
 *
 * Turbopack compiles the instrumentation graph and the server/route graph as
 * **separate module instances**, so this module (and its `registry`) exists
 * once per graph. `register()` only populates the instrumentation copy; the
 * `/api/metrics` route renders the route copy. That is why `renderMetrics()`
 * also calls this lazily — do not remove either call by "simplification".
 */
export function collectProcessMetrics(): void {
  if (processMetricsCollected) return;
  processMetricsCollected = true;
  safe(() => collectDefaultMetrics({ register: registry, prefix: "choretle_process_" }));
}

/** Isolate series between tests. */
export function resetMetrics(): void {
  registry.resetMetrics();
}

/**
 * Exposition body + content type for `GET /api/metrics`.
 *
 * Collect the process defaults here as well as in `register()`: the
 * instrumentation and route graphs get different module instances (see
 * `collectProcessMetrics`), and this is the registry the route actually
 * renders. Idempotent and cheap.
 */
export async function renderMetrics(): Promise<string> {
  collectProcessMetrics();
  return registry.metrics();
}

export function metricsContentType(): string {
  return registry.contentType;
}
