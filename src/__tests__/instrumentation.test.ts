import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/lib/logger.server", () => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

import { error as logError, info as logInfo } from "@/lib/logger.server";
import { onRequestError, register } from "@/instrumentation";

function poisonedError() {
  return Object.assign(new Error("boom"), {
    digest: "digest-123",
    code: "23505",
    detail: "Key (id)=(household-9f3c) already exists.",
    hint: "poison-hint",
    where: "poison-where",
  });
}

const request = {
  // Includes the query string, which must never be logged.
  path: "/api/jobs/abc?token=secret",
  method: "POST",
  headers: { "x-request-id": "req-abc" } as Record<string, string>,
};

const context = {
  routerKind: "App Router" as const,
  routePath: "/api/jobs/[jobId]",
  routeType: "route" as const,
  revalidateReason: undefined,
};

describe("onRequestError", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("logs the uncaught server error once with routePath, method, digest and a sanitized err", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");

    await onRequestError(poisonedError(), request, context);

    expect(logError).toHaveBeenCalledTimes(1);
    const [payload] = (logError as any).mock.calls[0];

    expect(payload.route).toBe("/api/jobs/[jobId]");
    expect(payload.method).toBe("POST");
    expect(payload.digest).toBe("digest-123");
    expect(payload.requestId).toBe("req-abc");
    expect(payload.err).toMatchObject({
      name: "Error",
      message: "boom",
      code: "23505",
    });

    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("?token");
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("household-9f3c");
    expect(serialized).not.toContain("poison-hint");
    expect(payload.err).not.toHaveProperty("detail");
  });

  it("logs nothing on the edge runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");

    await onRequestError(poisonedError(), request, context);

    expect(logError).not.toHaveBeenCalled();
  });

  it("never throws when the logger throws", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    (logError as any).mockImplementation(() => {
      throw new Error("logger exploded");
    });

    await expect(onRequestError(poisonedError(), request, context)).resolves.toBeUndefined();
  });
});

describe("scheduler logging", () => {
  it("routes the tick skip line through the logger", async () => {
    vi.stubEnv("SCHEDULER_ENABLED", "1");
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("VITEST", "");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PHASE", "");

    const scope = globalThis as any;
    const STARTED = Symbol.for("choretle.scheduler.started");
    const RUNNING = Symbol.for("choretle.scheduler.running");
    // A tick already running: `tickOnce` logs the skip and returns before the
    // dynamic `runTick` import, so no database is touched.
    scope[RUNNING] = true;
    delete scope[STARTED];

    try {
      await register();
    } finally {
      delete scope[RUNNING];
      delete scope[STARTED];
    }

    expect(logInfo).toHaveBeenCalledWith(
      "[scheduler] startup tick skipped: the previous one is still running",
    );
  });
});
