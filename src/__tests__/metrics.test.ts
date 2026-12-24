/**
 * P3 integration: the exposition route, driver timing and tick metrics.
 *
 * Every case resets the registry first, so a series left by one case cannot
 * satisfy another (the "isolated Registry" requirement).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./integration/harness";
import { signInAndGetHousehold } from "./integration/fixtures";
import { getDb, resetDb, withTx } from "@/db";
import { runWithTenant } from "@/db/tenant";
import { runTick } from "@/lib/tick";
import { poisonQuery } from "./helpers/o3Logs";
import {
  dbQueryDuration,
  registry,
  renderMetrics,
  resetMetrics,
  tickDuration,
  tickInFlight,
  tickJobs,
  tickUnits,
} from "@/lib/metrics";

describe("GET /api/metrics", () => {
  beforeEach(async () => {
    await resetDb();
    resetMetrics();
  });

  it("returns Prometheus text exposition including the request metric", async () => {
    const harness = new TestHarness();
    const first = await harness.invokeHandler("/api/metrics");

    expect(first.status).toBe(200);
    expect(first.headers["content-type"]).toContain("text/plain");
    expect(first.headers["content-type"]).toContain("version=0.0.4");
    expect(first.body).toContain("choretle_http_requests_total");
    // The serving registry must hold the process defaults itself. register()
    // runs in a different Turbopack graph/module instance, so its collection
    // alone leaves this registry empty — `renderMetrics()` collects lazily.
    expect(first.body).toContain("choretle_process_");

    // The route is itself wrapped with `withRoute`, so the *next* scrape sees
    // the labelled series this first call produced.
    const second = await harness.invokeHandler("/api/metrics");
    expect(second.body).toContain('route="GET /api/metrics"');
  });

  it("renderMetrics lazily collects process defaults on the serving registry", async () => {
    resetMetrics();

    const body = await renderMetrics();
    expect(body).toContain("choretle_process_");

    const names = registry.getMetricsAsArray().map((metric) => metric.name);
    expect(names.some((name) => name.startsWith("choretle_process_"))).toBe(true);
  });

  it("resetMetrics isolates series between cases", async () => {
    const harness = new TestHarness();
    await harness.invokeHandler("/api/metrics");

    resetMetrics();

    const after = await harness.invokeHandler("/api/metrics");
    expect(after.body).not.toContain('route="GET /api/metrics"');
  });
});

describe("database timing", () => {
  beforeEach(async () => {
    await resetDb();
    resetMetrics();
  });

  it("records owner, tenant and tx operations with their op label", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const db = getDb();

    await db.prepare("select 1 as n").get();
    await runWithTenant(householdId, () => db.prepare("select 1 as n").get());
    await withTx((tx) => tx.prepare("select 1 as n").get());

    const { values } = await dbQueryDuration.get();
    const ops = values.map((value) => value.labels.op);
    expect(ops).toContain("owner");
    expect(ops).toContain("tenant");
    expect(ops).toContain("tx");
  });

  it("does not expose pg pool gauges under PGlite", () => {
    expect(registry.getSingleMetric("choretle_db_pool_total")).toBeUndefined();
    expect(registry.getSingleMetric("choretle_db_pool_idle")).toBeUndefined();
    expect(registry.getSingleMetric("choretle_db_pool_waiting")).toBeUndefined();
  });
});

describe("tick metrics", () => {
  beforeEach(async () => {
    await resetDb();
    resetMetrics();
  });

  it("records a run's duration and outcome counts, and clears the in-flight gauge", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const result = await runTick(new Date());
    expect(result.unitsDone).toBe(1);

    const units = await tickUnits.get();
    const unitOutcomes = units.values.map((value) => value.labels.outcome);
    expect(unitOutcomes).toEqual(expect.arrayContaining(["done", "failed", "skipped"]));
    expect(units.values.find((value) => value.labels.outcome === "done")?.value).toBe(1);

    const jobs = await tickJobs.get();
    const jobOutcomes = jobs.values.map((value) => value.labels.outcome);
    expect(jobOutcomes).toEqual(
      expect.arrayContaining(["created", "lost", "auto_done", "takeovers_expired"]),
    );

    const inFlight = await tickInFlight.get();
    expect(inFlight.values[0]?.value).toBe(0);
  });

  it("clears in-flight and records a duration when the run throws", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    // Throw on the first statement inside runTick's `try` (reclaimLeases), so the
    // run rejects before any unit runs.
    const restore = poisonQuery(/UPDATE run_units\b/, new Error("reclaim exploded"));
    try {
      await expect(runTick(new Date())).rejects.toThrow("reclaim exploded");
    } finally {
      restore();
    }

    const inFlight = await tickInFlight.get();
    expect(inFlight.values[0]?.value).toBe(0);

    const duration = await tickDuration.get();
    expect(duration.values.length).toBeGreaterThan(0);
  });
});
