/**
 * P3: `register()` adds process metrics behind the nodejs guard, before the
 * scheduler's own `enabled()` gate. A scheduler-disabled deployment still
 * exposes them; the edge runtime never imports prom-client.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { register } from "@/instrumentation";
import { registry } from "@/lib/metrics";

function processMetrics(): string[] {
  return registry
    .getMetricsAsArray()
    .map((metric) => metric.name)
    .filter((name) => name.startsWith("choretle_process_"));
}

describe("register() process metrics", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("does not collect on the edge runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    expect(processMetrics()).toEqual([]);
  });

  it("collects on the nodejs runtime even with the scheduler disabled", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("SCHEDULER_ENABLED", "");
    await register();
    expect(processMetrics().length).toBeGreaterThan(0);

    const scope = globalThis as any;
    // The scheduler gate returned before it could arm anything.
    expect(scope[Symbol.for("choretle.scheduler.started")]).toBeUndefined();
  });
});
