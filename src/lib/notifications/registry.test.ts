import { describe, expect, it } from "vitest";
import { getNotificationDefinition, isNotificationType, REGISTRY } from "./registry";

const VALID = {
  jobId: "job-1",
  jobName: "Dishes",
  points: 5,
  reason: "stale" as const,
};

describe("notification registry", () => {
  it("registers job_auto_approved with a validating payload, category and no default audience", () => {
    expect(isNotificationType("job_auto_approved")).toBe(true);
    expect(Object.keys(REGISTRY)).toEqual(["job_auto_approved", "auto_approval_digest"]);

    const definition = getNotificationDefinition("job_auto_approved");
    expect(definition).not.toBeNull();
    expect(definition!.category).toBe("points");
    expect(definition!.defaultAudience).toBeNull();
    expect(definition!.validate(VALID)).toBe(true);
  });

  it("rejects unknown type strings, including inherited object names", () => {
    for (const type of ["nope", "toString", "constructor", "__proto__", "hasOwnProperty"]) {
      expect(isNotificationType(type)).toBe(false);
      expect(getNotificationDefinition(type)).toBeNull();
    }
  });

  it("rejects malformed payloads", () => {
    const definition = getNotificationDefinition("job_auto_approved")!;

    expect(definition.validate({ ...VALID, jobId: "" })).toBe(false);
    expect(definition.validate({ ...VALID, jobId: 42 })).toBe(false);
    const { jobId: _jobId, ...missingJobId } = VALID;
    expect(definition.validate(missingJobId)).toBe(false);

    expect(definition.validate({ ...VALID, reason: "because" })).toBe(false);
    expect(definition.validate({ ...VALID, reason: undefined })).toBe(false);

    expect(definition.validate({ ...VALID, points: "5" })).toBe(false);
    expect(definition.validate({ ...VALID, points: Number.NaN })).toBe(false);
    expect(definition.validate({ ...VALID, points: Number.POSITIVE_INFINITY })).toBe(false);

    expect(definition.validate(null)).toBe(false);
    expect(definition.validate([])).toBe(false);
    expect(definition.validate("job_auto_approved")).toBe(false);
  });

  it("registers auto_approval_digest with a parent audience and a day-key validator", () => {
    expect(isNotificationType("auto_approval_digest")).toBe(true);

    const definition = getNotificationDefinition("auto_approval_digest")!;
    expect(definition.category).toBe("points");
    expect(definition.defaultAudience).toEqual({ kind: "role", role: "parent" });

    const valid = { count: 2, localDate: "2026-12-06" };
    expect(definition.validate(valid)).toBe(true);
    expect(definition.validate({ ...valid, count: 1 })).toBe(true);
  });

  it("rejects malformed auto_approval_digest payloads", () => {
    const definition = getNotificationDefinition("auto_approval_digest")!;
    const valid = { count: 2, localDate: "2026-12-06" };

    for (const count of [0, -1, 1.5, "2"]) {
      expect(definition.validate({ ...valid, count })).toBe(false);
    }
    for (const localDate of ["today", "2026-12-6", undefined]) {
      expect(definition.validate({ ...valid, localDate })).toBe(false);
    }

    const { count: _count, ...missingCount } = valid;
    expect(definition.validate(missingCount)).toBe(false);
    expect(definition.validate(null)).toBe(false);
    expect(definition.validate([])).toBe(false);
  });
});
