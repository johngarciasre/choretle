import { describe, it, expect } from "vitest";
import {
  amnestyRefund,
  assignmentFee,
  falseVerificationPenalty,
  forgivenessRefund,
  lossPenalty,
  resolveJobPoints,
  uncompletionWorkerPenalty,
  verificationFee,
} from "./score";

describe("resolveJobPoints", () => {
  it("treats a missing base as zero", () => {
    expect(resolveJobPoints(null as any, 0, 0)).toBe(0);
    expect(resolveJobPoints(undefined as any, 5, 0)).toBe(5);
    expect(resolveJobPoints(0, 0, 0)).toBe(0);
  });

  it("adds and subtracts the adjustment", () => {
    expect(resolveJobPoints(10, 5, 0)).toBe(15);
    expect(resolveJobPoints(10, -5, 0)).toBe(5);
  });

  it("clamps a negative adjusted amount to zero", () => {
    expect(resolveJobPoints(10, -15, 0)).toBe(0);
    expect(resolveJobPoints(0, -1, 25)).toBe(0);
  });

  it("applies a boost and caps it at 35%", () => {
    expect(resolveJobPoints(10, 0, 0)).toBe(10);
    expect(resolveJobPoints(10, 0, 35)).toBe(13);
    expect(resolveJobPoints(10, 0, 100)).toBe(13);
    expect(resolveJobPoints(10, 0, -10)).toBe(10);
  });

  it("floors the boosted score", () => {
    expect(resolveJobPoints(3, 0, 0)).toBe(3);
    expect(resolveJobPoints(10, 0, 25)).toBe(12);
    expect(resolveJobPoints(7, 0, 15)).toBe(8); // 8.05
  });
});

describe("fees", () => {
  it("rounds assignment fees down", () => {
    expect(assignmentFee(10, 25)).toBe(2);
    expect(assignmentFee(3, 10)).toBe(0);
    expect(assignmentFee(99, 25)).toBe(24);
  });

  it("rounds verification fees down", () => {
    expect(verificationFee(10, 25)).toBe(2);
    expect(verificationFee(3, 10)).toBe(0);
  });

  it("stops the assignment fee at a zero value", () => {
    expect(assignmentFee(-10, 25)).toBe(0);
    expect(assignmentFee(null as any, 25)).toBe(0);
  });

  it("stops the verification fee at a zero score", () => {
    expect(verificationFee(-10, 25)).toBe(0);
    expect(verificationFee(null as any, 25)).toBe(0);
  });

  it("treats a negative percentage as zero, never a credit", () => {
    expect(assignmentFee(10, -25)).toBe(0);
    expect(verificationFee(10, -25)).toBe(0);
  });
});

describe("penalties", () => {
  it("rounds the loss penalty up on base + adjustment", () => {
    expect(lossPenalty(10, 0, 25)).toBe(3);
    expect(lossPenalty(10, 2, 25)).toBe(3);
    expect(lossPenalty(1, 0, 25)).toBe(1);
  });

  it("rounds the un-completion worker penalty up", () => {
    expect(uncompletionWorkerPenalty(10, 0, 25)).toBe(3);
    expect(uncompletionWorkerPenalty(10, -10, 25)).toBe(0);
  });

  it("clamps a negative base + adjustment to zero", () => {
    expect(lossPenalty(5, -10, 25)).toBe(0);
    expect(uncompletionWorkerPenalty(5, -10, 25)).toBe(0);
  });

  it("rounds the false-verification penalty up on the fee", () => {
    expect(falseVerificationPenalty(2, 100)).toBe(2);
    expect(falseVerificationPenalty(3, 10)).toBe(1);
    expect(falseVerificationPenalty(-3, 100)).toBe(0);
  });

  it("matches the plan's 10-point example", () => {
    // Done, leader-assigned: worker +10, assigner +2, verifier +2.
    expect(resolveJobPoints(10, 0, 0)).toBe(10);
    expect(assignmentFee(10, 25)).toBe(2);
    expect(verificationFee(10, 25)).toBe(2);
    // Lost, leader-assigned: worker -3, assigner +2.
    expect(lossPenalty(10, 0, 25)).toBe(3);
    // Lost, self-assigned: worker -3 and the +1 extra is applied separately.
    expect(lossPenalty(10, 0, 25) + 1).toBe(4);
  });

  it("treats a negative penalty percentage as zero, never a credit", () => {
    expect(lossPenalty(10, 0, -25)).toBe(0);
    expect(uncompletionWorkerPenalty(10, 0, -25)).toBe(0);
    expect(falseVerificationPenalty(2, -100)).toBe(0);
  });
});

describe("amnestyRefund", () => {
  it("refunds the debt down to zero", () => {
    expect(amnestyRefund(20, -10)).toBe(10);
    expect(amnestyRefund(20, -20)).toBe(20);
    expect(amnestyRefund(20, -50)).toBe(20);
  });

  it("may use points re-earned since the debt", () => {
    expect(amnestyRefund(20, 5)).toBe(0);
    expect(amnestyRefund(20, 0)).toBe(0);
  });

  it("clamps negative inputs", () => {
    expect(amnestyRefund(-20, -10)).toBe(0);
    expect(amnestyRefund(20, 10)).toBe(0);
  });
});

describe("forgivenessRefund", () => {
  it("returns the full outstanding debt for -1", () => {
    expect(forgivenessRefund(20, -1)).toBe(20);
    expect(forgivenessRefund(-20, -1)).toBe(0);
  });

  it("returns a partial amount and never more than outstanding", () => {
    expect(forgivenessRefund(20, 5)).toBe(5);
    expect(forgivenessRefund(20, 50)).toBe(20);
    expect(forgivenessRefund(20, 0)).toBe(0);
  });

  it("clamps negative inputs and never passes the outstanding loss", () => {
    expect(forgivenessRefund(-20, 10)).toBe(0);
    expect(forgivenessRefund(20, -10)).toBe(0);
  });
});
