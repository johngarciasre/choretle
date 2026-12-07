import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/lib/logger.server", () => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

import { error as logError } from "@/lib/logger.server";
import { logRequestError, sanitizeError } from "./logRequestError";

function poisonedPgError() {
  return Object.assign(new Error("duplicate key value violates unique constraint"), {
    code: "23505",
    detail: "Key (id)=(household-9f3c) already exists.",
    hint: "poison-hint",
    where: "poison-where",
  });
}

describe("logRequestError", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stamps requestId + route and sanitizes a pg error (no detail/hint/where/ids)", () => {
    const request = { headers: new Headers({ "x-request-id": "req-abc" }) };

    logRequestError(request, poisonedPgError(), "Job lookup failed", "POST /api/jobs/[jobId]");

    expect(logError).toHaveBeenCalledTimes(1);
    const [payload, message] = (logError as any).mock.calls[0];

    expect(message).toBe("Job lookup failed");
    expect(payload.requestId).toBe("req-abc");
    expect(payload.route).toBe("POST /api/jobs/[jobId]");
    expect(payload.err).toMatchObject({
      name: "Error",
      message: "duplicate key value violates unique constraint",
      code: "23505",
    });
    expect(typeof payload.err.stack).toBe("string");

    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("household-9f3c");
    expect(serialized).not.toContain("poison-hint");
    expect(serialized).not.toContain("poison-where");
    expect(payload.err).not.toHaveProperty("detail");
    expect(payload.err).not.toHaveProperty("hint");
    expect(payload.err).not.toHaveProperty("where");
  });

  it("omits requestId when the request carries no header (never invents one)", () => {
    logRequestError({ headers: new Headers() }, new Error("boom"), "Boom", "GET /api/dashboard");

    const [payload] = (logError as any).mock.calls[0];
    expect(payload).not.toHaveProperty("requestId");
    expect(payload.route).toBe("GET /api/dashboard");
  });

  it("sanitizeError keeps only name, message, stack and code", () => {
    const sanitized = sanitizeError(poisonedPgError());
    expect(Object.keys(sanitized).sort()).toEqual(["code", "message", "name", "stack"]);
  });

  it("sanitizeError handles a thrown string", () => {
    expect(sanitizeError("thrown string")).toEqual({ name: "string", message: "thrown string" });
  });
});
