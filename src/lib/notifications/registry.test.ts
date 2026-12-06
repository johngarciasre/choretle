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
    expect(Object.keys(REGISTRY)).toEqual(["job_auto_approved"]);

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
});
