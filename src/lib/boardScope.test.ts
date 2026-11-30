/**
 * P7 (D13/D26): who sees whose work.
 *
 * The predicate is `isRestrictedSession()` — a PIN session is restricted whatever
 * the person's role is, and an adult session is not restricted by it. No test in
 * here passes a role string to a visibility decision, because the code never
 * reads one.
 */
import { describe, expect, it } from "vitest";
import type { AuthResult } from "./auth";
import { isOwnRecordOnly, normalizeBoardScope, seesHouseholdBoard } from "./boardScope";

const leader: AuthResult = {
  userId: "user-parent",
  householdId: "house-1",
  membershipId: "mem-parent",
  role: "parent",
  kind: "adult",
};

const helperWithEmail: AuthResult = {
  userId: "user-helper",
  householdId: "house-1",
  membershipId: "mem-helper",
  role: "helper",
  kind: "adult",
};

const kidPin: AuthResult = {
  userId: "user-kid",
  householdId: "house-1",
  membershipId: "mem-kid",
  role: "child",
  kind: "kid",
};

const parentPin: AuthResult = {
  userId: "user-parent",
  householdId: "house-1",
  membershipId: "mem-parent",
  role: "parent",
  kind: "tablet_adult",
};

describe("normalizeBoardScope", () => {
  it("accepts the two legal values and defaults everything else to 'own'", () => {
    expect(normalizeBoardScope("household")).toBe("household");
    expect(normalizeBoardScope("own")).toBe("own");
    expect(normalizeBoardScope(undefined)).toBe("own");
    expect(normalizeBoardScope(null)).toBe("own");
    expect(normalizeBoardScope("everyone")).toBe("own");
    expect(normalizeBoardScope(1)).toBe("own");
  });
});

describe("seesHouseholdBoard", () => {
  it("keeps a restricted session on its own work by default", () => {
    expect(seesHouseholdBoard(kidPin, "own")).toBe(false);
    expect(seesHouseholdBoard(kidPin, undefined)).toBe(false);
    expect(seesHouseholdBoard(parentPin, "own")).toBe(false);
  });

  it("widens a restricted session when the household shares its board", () => {
    expect(seesHouseholdBoard(kidPin, "household")).toBe(true);
    expect(seesHouseholdBoard(parentPin, "household")).toBe(true);
  });

  it("does not change what a non-restricted session's board shows", () => {
    // The setting is about non-leaders (D13); a leader's board is today's board.
    expect(seesHouseholdBoard(leader, "own")).toBe(false);
    expect(seesHouseholdBoard(leader, "household")).toBe(false);
    expect(seesHouseholdBoard(helperWithEmail, "household")).toBe(false);
  });

  it("is false without a session", () => {
    expect(seesHouseholdBoard(null, "household")).toBe(false);
  });
});

describe("isOwnRecordOnly", () => {
  it("limits a restricted session to its own record until the board is shared", () => {
    expect(isOwnRecordOnly(kidPin, "own")).toBe(true);
    expect(isOwnRecordOnly(kidPin, "household")).toBe(false);
  });

  it("never limits a non-restricted session", () => {
    expect(isOwnRecordOnly(leader, "own")).toBe(false);
    expect(isOwnRecordOnly(helperWithEmail, "own")).toBe(false);
    expect(isOwnRecordOnly(null, "own")).toBe(false);
  });
});
