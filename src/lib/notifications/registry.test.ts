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
    expect(Object.keys(REGISTRY)).toEqual([
      "job_auto_approved",
      "auto_approval_digest",
      "season_closed",
      "coupon_awarded",
    ]);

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

  it("registers season_closed with an awards category, a household audience and a validator", () => {
    expect(isNotificationType("season_closed")).toBe(true);

    const definition = getNotificationDefinition("season_closed")!;
    expect(definition.category).toBe("awards");
    expect(definition.defaultAudience).toEqual({ kind: "household" });

    const valid = {
      periodId: "ap-1",
      seasonNumber: 3,
      startsOn: "2026-03-02",
      endsOn: "2026-03-15",
      championName: "Ann",
    };
    expect(definition.validate(valid)).toBe(true);
    expect(definition.validate({ ...valid, championName: null })).toBe(true);
  });

  it("rejects malformed season_closed payloads", () => {
    const definition = getNotificationDefinition("season_closed")!;
    const valid = {
      periodId: "ap-1",
      seasonNumber: 3,
      startsOn: "2026-03-02",
      endsOn: "2026-03-15",
      championName: "Ann",
    };

    for (const periodId of ["", "   ", 3, undefined]) {
      expect(definition.validate({ ...valid, periodId })).toBe(false);
    }
    for (const seasonNumber of [0, -1, 1.5, "3", Number.NaN]) {
      expect(definition.validate({ ...valid, seasonNumber })).toBe(false);
    }
    for (const startsOn of ["2026-3-2", "not-a-day", "", undefined]) {
      expect(definition.validate({ ...valid, startsOn })).toBe(false);
    }
    for (const endsOn of ["15/03/2026", "2026-3-15", undefined]) {
      expect(definition.validate({ ...valid, endsOn })).toBe(false);
    }
    for (const championName of ["", "   ", 3, undefined]) {
      expect(definition.validate({ ...valid, championName })).toBe(false);
    }

    const { periodId: _periodId, ...missingPeriod } = valid;
    expect(definition.validate(missingPeriod)).toBe(false);
    expect(definition.validate(null)).toBe(false);
    expect(definition.validate([])).toBe(false);
  });

  it("registers coupon_awarded with an awards category, no default audience and a validator", () => {
    expect(isNotificationType("coupon_awarded")).toBe(true);

    const definition = getNotificationDefinition("coupon_awarded")!;
    expect(definition.category).toBe("awards");
    expect(definition.defaultAudience).toBeNull();

    for (const kind of ["unicorn_time", "leader_appreciation"]) {
      const valid = {
        couponId: "cp-1",
        kind,
        label: "30-minute Unicorn Time",
      };
      expect(definition.validate(valid)).toBe(true);
    }
  });

  it("rejects malformed coupon_awarded payloads", () => {
    const definition = getNotificationDefinition("coupon_awarded")!;
    const valid = {
      couponId: "cp-1",
      kind: "unicorn_time",
      label: "30-minute Unicorn Time",
    };

    for (const couponId of ["", "   ", 3, undefined]) {
      expect(definition.validate({ ...valid, couponId })).toBe(false);
    }
    for (const kind of ["gold", "", undefined]) {
      expect(definition.validate({ ...valid, kind })).toBe(false);
    }
    for (const label of ["", "   ", 3, undefined]) {
      expect(definition.validate({ ...valid, label })).toBe(false);
    }

    const { couponId: _couponId, ...missingCoupon } = valid;
    expect(definition.validate(missingCoupon)).toBe(false);
    expect(definition.validate(null)).toBe(false);
    expect(definition.validate([])).toBe(false);
  });
});
