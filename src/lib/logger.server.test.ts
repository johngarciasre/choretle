import { describe, it, expect, afterEach } from "vitest";
import { Writable } from "node:stream";
import { trace } from "@opentelemetry/api";
import { createLogger } from "./logger.server";
import { startInMemoryTracing, type InMemoryTracing } from "./tracing.test-utils";

function collect() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  return { lines, stream };
}

describe("createLogger line shape (O1)", () => {
  it("emits NDJSON with message, a string level label, ISO timestamp and service/env", () => {
    const { lines, stream } = collect();
    const logger = createLogger({ destination: stream, level: "info", env: "staging", pretty: false });

    logger.info("hello world");

    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0].trimEnd());

    expect(line.message).toBe("hello world");
    expect(line.level).toBe("info");
    expect(typeof line.level).toBe("string");

    // ISO-8601 round-trips exactly.
    expect(typeof line.timestamp).toBe("string");
    expect(new Date(line.timestamp).toISOString()).toBe(line.timestamp);

    expect(line.service).toBe("choretle");
    expect(line.env).toBe("staging");

    // pino's defaults must be gone.
    expect(line).not.toHaveProperty("time");
    expect(line).not.toHaveProperty("pid");
    expect(line).not.toHaveProperty("hostname");
    expect(typeof line.level).not.toBe("number");
  });

  it("falls back to the default level instead of going silent on an invalid level", () => {
    const { lines, stream } = collect();
    const logger = createLogger({ destination: stream, level: "inf0", env: "test", pretty: false });

    logger.info("still logs");

    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0].trimEnd());
    expect(line.message).toBe("still logs");
    // Vitest's NODE_ENV is "test", so the non-dev default is "info".
    expect(line.level).toBe("info");
  });
});

describe("createLogger trace mixin (T4)", () => {
  let sdk: InMemoryTracing | undefined;

  afterEach(() => {
    sdk?.stop();
    sdk = undefined;
  });

  it("stamps traceId and spanId into a line logged inside an active span", async () => {
    sdk = startInMemoryTracing();
    const { lines, stream } = collect();
    const logger = createLogger({ destination: stream, level: "info", env: "test", pretty: false });

    await trace.getTracer("test").startActiveSpan("logger.test.span", async () => {
      logger.info("inside a span");
    });

    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0].trimEnd());
    expect(line.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(line.spanId).toMatch(/^[0-9a-f]{16}$/);
  });

  it("omits the keys entirely when no span is active", () => {
    const { lines, stream } = collect();
    const logger = createLogger({ destination: stream, level: "info", env: "test", pretty: false });

    logger.info("outside any span");

    const line = JSON.parse(lines[0].trimEnd());
    expect(line).not.toHaveProperty("traceId");
    expect(line).not.toHaveProperty("spanId");
    // Absent, not present-and-undefined.
    expect(Object.keys(line)).not.toContain("traceId");
    expect(Object.keys(line)).not.toContain("spanId");
  });
});
