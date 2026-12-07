/**
 * OpenTelemetry tracing (P4, T1–T5).
 *
 * `@vercel/otel`'s `registerOTel()` owns the SDK; this module is the small API
 * the rest of the app uses:
 *
 *   - `withSpan(name, fn, attributes)` — one span around `fn`, ended in a
 *     `finally` so a throwing body still closes it. A **no-op fast path** calls
 *     `fn(undefined)` when tracing is off, so custom spans cost nothing on a
 *     normal server.
 *   - `tracingConfigured()` — the explicit opt-in (`TRACING_ENABLED=1`, default
 *     off), mirrors `SCHEDULER_ENABLED`'s dev-laptop rule.
 *   - `tracingRegistrationEnabled()` — also refuses vitest and `next build`, so
 *     `register()` never starts a live SDK there; the tracer tests start their
 *     own in-memory SDK.
 *
 * No import-time side effects: importing this module starts nothing.
 */
import { trace } from "@opentelemetry/api";
import type { Attributes, Span } from "@opentelemetry/api";

/** Explicit opt-in. Tracing is off by default everywhere. */
export function tracingConfigured(): boolean {
  return process.env.TRACING_ENABLED === "1";
}

/**
 * May `register()` start the SDK in this process? Mirrors `instrumentation.ts`'s
 * `enabled()`: a test run and a production build must stay inert.
 */
export function tracingRegistrationEnabled(): boolean {
  if (!tracingConfigured()) return false;
  if (process.env.VITEST || process.env.NODE_ENV === "test") return false;
  if (process.env.NEXT_PHASE === "phase-production-build") return false;
  return true;
}

/**
 * Run `fn` inside one active span named `name`.
 *
 * `startActiveSpan` makes the span the active context for the callback, so a
 * nested `withSpan` becomes its child. The span is ended in the `finally`; the
 * callback's error propagates unchanged.
 */
export async function withSpan<T>(
  name: string,
  fn: (span: Span | undefined) => Promise<T>,
  attributes?: Attributes,
): Promise<T> {
  if (!tracingConfigured()) return fn(undefined);

  return trace.getTracer("choretle").startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } finally {
      span.end();
    }
  });
}
