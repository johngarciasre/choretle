/**
 * Node.js-only instrumentation body.
 *
 * Loaded dynamically from `src/instrumentation.ts` strictly inside
 * `if (process.env.NEXT_RUNTIME === "nodejs")` so Turbopack can eliminate this
 * entire graph from the Edge Instrumentation bundle.
 */

import type { Instrumentation } from "next";

const TICK_INTERVAL_MS = 15 * 60 * 1000;
const STARTED = Symbol.for("choretle.scheduler.started");
/**
 * In-process re-entrancy flag. A tick that outlives the interval would otherwise
 * overlap itself; on the single-container deployment this is the *only*
 * concurrency there is, so the claim protocol alone is not enough.
 */
const RUNNING = Symbol.for("choretle.scheduler.running");

type SchedulerGlobal = typeof globalThis & {
  [STARTED]?: boolean;
  [RUNNING]?: boolean;
};

/** Whether the scheduler may run at all. Runtime check happens in `registerNode()`. */
function enabled(): boolean {
  if (process.env.SCHEDULER_ENABLED !== "1") return false;
  if (process.env.VITEST || process.env.NODE_ENV === "test") return false;
  // `next build` sets NEXT_PHASE; a build has no business touching a database.
  if (process.env.NEXT_PHASE === "phase-production-build") return false;
  return true;
}

/** One tick, never throwing. */
async function tickOnce(reason: "startup" | "interval"): Promise<void> {
  const { info, error } = await import("./lib/logger.server");
  const scope = globalThis as SchedulerGlobal;
  if (scope[RUNNING]) {
    info(`[scheduler] ${reason} tick skipped: the previous one is still running`);
    return;
  }
  scope[RUNNING] = true;
  try {
    const { runTick } = await import("./lib/tick");
    const result = await runTick(new Date());
    if (result.unitsPlanned > 0 || result.unitsFailed > 0) {
      info(
        `[scheduler] ${reason} tick: ${result.unitsDone}/${result.unitsPlanned} units, ` +
          `${result.jobsCreated} created, ${result.jobsLost} lost, ${result.unitsFailed} failed`,
      );
    }
  } catch (err) {
    error({ err: err instanceof Error ? err.message : String(err) }, `[scheduler] ${reason} tick failed`);
  } finally {
    scope[RUNNING] = false;
  }
}

export async function registerNode(): Promise<void> {
  // Process metrics are independent of the scheduler: a deployment with
  // SCHEDULER_ENABLED off still exposes them. Never let it break startup.
  try {
    const { collectProcessMetrics } = await import("./lib/metrics");
    collectProcessMetrics();
  } catch {
    // Observability must not fail startup.
  }

  // T1: one registration path. Gated by TRACING_ENABLED and refused under
  // vitest/`next build` by `tracingRegistrationEnabled()`.
  try {
    const { tracingRegistrationEnabled } = await import("./lib/tracing");
    if (tracingRegistrationEnabled()) {
      const { registerOTel } = await import("@vercel/otel");
      const { PgInstrumentation } = await import("@opentelemetry/instrumentation-pg");
      registerOTel({ serviceName: "choretle", instrumentations: [new PgInstrumentation()] });
    }
  } catch {
    // Observability must not fail startup.
  }

  if (!enabled()) return;

  const scope = globalThis as SchedulerGlobal;
  if (scope[STARTED]) return;
  scope[STARTED] = true;

  await tickOnce("startup");

  const timer = setInterval(() => {
    // Not awaited by design: the interval callback must not hand Node a promise
    // to reject. `tickOnce` swallows its own errors.
    void tickOnce("interval");
  }, TICK_INTERVAL_MS);

  // A timer alone should not keep the process alive during shutdown.
  if (typeof timer.unref === "function") timer.unref();
}

/**
 * O4's uncaught-error funnel for the Node.js runtime.
 *
 * `request.path` carries the query string and dynamic ids, so it is never
 * logged — `context.routePath` is the pattern (`/api/jobs/[jobId]`). The
 * request id comes from the middleware-set header. Must never throw: an
 * observability failure cannot become a second error.
 */
export const onRequestErrorNode: Instrumentation.onRequestError = async (err, request, context) => {
  try {
    const { logRequestError } = await import("./lib/logRequestError");

    const digest =
      typeof err === "object" && err !== null && "digest" in err
        ? String((err as { digest: unknown }).digest)
        : undefined;

    logRequestError(request, err, "Unhandled server error", context.routePath, {
      method: request.method,
      digest,
    });
  } catch {
    // Observability must never fail a request.
  }
};
