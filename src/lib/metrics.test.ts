/**
 * P3 metrics module: the `withRoute` wrapper contract and import inertness.
 *
 * The cardinality guard is the one worth protecting: the route label is the
 * frozen vocabulary string, never the request pathname. A dynamic id in the URL
 * must not become a label.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  collectProcessMetrics,
  dbQueryDuration,
  httpRequestDuration,
  httpRequests,
  registry,
  resetMetrics,
  timeQuery,
  withRoute,
} from "./metrics";

function request(path: string, method = "GET"): NextRequest {
  return new NextRequest(`http://localhost${path}`, { method });
}

describe("metrics import inertness", () => {
  it("registers instruments but starts no process/default metrics on import", () => {
    const names = registry.getMetricsAsArray().map((metric) => metric.name);
    expect(names).toContain("choretle_http_requests_total");
    expect(names.some((name) => name.startsWith("choretle_process_"))).toBe(false);
  });

  it("collectProcessMetrics is idempotent and adds the prefixed defaults", () => {
    collectProcessMetrics();
    collectProcessMetrics();
    const names = registry.getMetricsAsArray().map((metric) => metric.name);
    expect(names.some((name) => name.startsWith("choretle_process_"))).toBe(true);
    // A duplicate register would throw, so reaching here proves idempotence.
  });
});

describe("withRoute", () => {
  beforeEach(() => {
    resetMetrics();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("records one request under the given label, never the dynamic pathname", async () => {
    const wrapper = withRoute("GET /api/jobs/[jobId]", async () =>
      new Response("ok", { status: 201 }),
    );

    const response = await wrapper(request("/api/jobs/abc-123?token=secret"), undefined);
    expect(response.status).toBe(201);
    await expect(response.text()).resolves.toBe("ok");

    const { values } = await httpRequests.get();
    const hit = values.find(
      (value) =>
        value.labels.route === "GET /api/jobs/[jobId]" &&
        value.labels.method === "GET" &&
        value.labels.code === "201",
    );
    expect(hit?.value).toBe(1);

    // The cardinality guard: no label value carries the dynamic id or query.
    const serialized = JSON.stringify(values);
    expect(serialized).not.toContain("abc-123");
    expect(serialized).not.toContain("token=secret");
    expect(values.every((value) => value.labels.route !== "/api/jobs/abc-123")).toBe(true);

    const durations = await httpRequestDuration.get();
    const observed = durations.values.find(
      (value) =>
        value.metricName === "choretle_http_request_duration_seconds_count" &&
        value.labels.route === "GET /api/jobs/[jobId]" &&
        value.labels.method === "GET",
    );
    expect(observed?.value).toBe(1);
  });

  it("swallows a throwing metric call and still returns the handler response", async () => {
    vi.spyOn(httpRequests, "inc").mockImplementation(() => {
      throw new Error("metrics exploded");
    });
    vi.spyOn(httpRequestDuration, "observe").mockImplementation(() => {
      throw new Error("metrics exploded");
    });

    const wrapper = withRoute("GET /api/boom", async () => new Response("still here"));
    const response = await wrapper(request("/api/boom"), undefined);
    await expect(response.text()).resolves.toBe("still here");
  });

  it("rethrows a thrown handler after recording a 500-class request", async () => {
    const wrapper = withRoute("GET /api/boom", async () => {
      throw new Error("handler exploded");
    });

    await expect(wrapper(request("/api/boom"), undefined)).rejects.toThrow("handler exploded");

    const { values } = await httpRequests.get();
    const hit = values.find(
      (value) => value.labels.route === "GET /api/boom" && value.labels.code === "500",
    );
    expect(hit?.value).toBe(1);
  });
});

describe("timeQuery", () => {
  beforeEach(() => {
    resetMetrics();
  });

  it("rethrows the same error and records the observation", async () => {
    const boom = new Error("boom");

    await expect(timeQuery("owner", () => Promise.reject(boom))).rejects.toBe(boom);

    const { values } = await dbQueryDuration.get();
    expect(values.some((value) => value.labels.op === "owner")).toBe(true);
  });
});
