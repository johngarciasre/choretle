import { describe, it, expect } from "vitest";
import { Writable } from "node:stream";
import { createLogger } from "./logger.server";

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
