import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { withSpan, tracingConfigured, tracingRegistrationEnabled } from "./tracing";
import { startInMemoryTracing, type InMemoryTracing } from "./tracing.test-utils";

const ENV_KEYS = ["TRACING_ENABLED", "VITEST", "NODE_ENV", "NEXT_PHASE"] as const;
const savedEnv = { ...process.env };

function restoreEnv(): void {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else setEnv(key, savedEnv[key]!);
  }
}

/** `NODE_ENV` is typed readonly by @types/node; the gate reads it at runtime. */
function setEnv(key: string, value: string): void {
  (process.env as Record<string, string | undefined>)[key] = value;
}

describe("withSpan when tracing is off", () => {
  beforeEach(() => {
    delete process.env.TRACING_ENABLED;
  });
  afterEach(restoreEnv);

  it("calls the body with no span and starts nothing", async () => {
    let received: unknown = "unset";
    const result = await withSpan("choretle.test", async (span) => {
      received = span;
      return 41;
    });

    expect(result).toBe(41);
    expect(received).toBeUndefined();
    expect(tracingConfigured()).toBe(false);
  });
});

describe("withSpan with an in-memory SDK", () => {
  let sdk: InMemoryTracing;

  beforeEach(() => {
    sdk = startInMemoryTracing();
  });
  afterEach(() => {
    sdk.stop();
    restoreEnv();
  });

  it("records the name and attributes and ends the span", async () => {
    await withSpan(
      "choretle.test.record",
      async (span) => {
        span?.setAttribute("answer", 42);
      },
      { run_id: "run-test" },
    );

    const spans = sdk.exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0].name).toBe("choretle.test.record");
    expect(spans[0].attributes).toMatchObject({ run_id: "run-test", answer: 42 });
  });

  it("ends the span when the body throws, and rethrows", async () => {
    await expect(
      withSpan("choretle.test.throw", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    const spans = sdk.exporter.getFinishedSpans();
    expect(spans.map((span) => span.name)).toEqual(["choretle.test.throw"]);
    // `end()` was reached even though the body rejected.
    expect(spans[0].ended).toBe(true);
  });

  it("makes a nested call a child of the outer span", async () => {
    await withSpan("choretle.test.parent", async (parent) => {
      expect(parent?.spanContext().spanId).toBeTruthy();
      await withSpan("choretle.test.child", async () => {});
    });

    const spans = sdk.exporter.getFinishedSpans();
    const parent = spans.find((span) => span.name === "choretle.test.parent");
    const child = spans.find((span) => span.name === "choretle.test.child");

    expect(parent).toBeDefined();
    expect(child).toBeDefined();
    expect(child!.parentSpanContext?.spanId).toBe(parent!.spanContext().spanId);
    expect(child!.spanContext().traceId).toBe(parent!.spanContext().traceId);
  });
});

describe("tracingRegistrationEnabled (T1 gate)", () => {
  afterEach(restoreEnv);

  it("is false with the env unset", () => {
    delete process.env.TRACING_ENABLED;
    expect(tracingRegistrationEnabled()).toBe(false);
  });

  it("is false under vitest even when tracing is enabled", () => {
    setEnv("TRACING_ENABLED", "1");
    setEnv("VITEST", "true");
    expect(tracingRegistrationEnabled()).toBe(false);
  });

  it("is true with the env set outside the test runner and a build", () => {
    setEnv("TRACING_ENABLED", "1");
    setEnv("VITEST", "");
    setEnv("NODE_ENV", "development");
    setEnv("NEXT_PHASE", "");
    expect(tracingRegistrationEnabled()).toBe(true);
  });

  it("is false under NODE_ENV=test and during a production build", () => {
    setEnv("TRACING_ENABLED", "1");
    delete process.env.VITEST;
    setEnv("NODE_ENV", "test");
    setEnv("NEXT_PHASE", "");
    expect(tracingRegistrationEnabled()).toBe(false);

    setEnv("NODE_ENV", "production");
    setEnv("NEXT_PHASE", "phase-production-build");
    expect(tracingRegistrationEnabled()).toBe(false);
  });
});
