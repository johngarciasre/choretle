import { describe, expect, it } from "vitest";
import {
  OWNER_RELEASE_LABEL,
  isRequester,
  rejectActionLabel,
  takeoverBoardMarker,
  takeoverDeadlineLabel,
  takeoverRequestPrompt,
} from "./reviewCopy";

/**
 * §10's copy rule: the owner's sentence is consent, never judgement. The repo
 * has no component-test harness yet, so the strings live in a plain module both
 * the job page and the board import, and this node test pins them.
 */
describe("owner-facing takeover copy (§10, O4)", () => {
  it("labels the assignee's action exactly Release", () => {
    expect(OWNER_RELEASE_LABEL).toBe("Release");
  });

  it("never says approve, in any case", () => {
    const strings = [
      OWNER_RELEASE_LABEL,
      takeoverRequestPrompt("Alice"),
      takeoverBoardMarker("Alice"),
    ];
    for (const text of strings) {
      expect(text.toLowerCase()).not.toContain("approve");
    }
  });

  it("names the requester in the job-page prompt and the board marker", () => {
    expect(takeoverRequestPrompt("Alice")).toBe("Alice would like to take this");
    expect(takeoverBoardMarker("Alice")).toBe("Alice asked to take this");
  });
});

describe("queue labels (§10, P5)", () => {
  it("calls the date a Deadline unless the row actually expired", () => {
    for (const status of ["pending", "approved", "rejected", "cancelled"]) {
      expect(takeoverDeadlineLabel(status)).toBe("Deadline");
      expect(takeoverDeadlineLabel(status)).not.toBe("Expired");
    }
    expect(takeoverDeadlineLabel("expired")).toBe("Expired");
  });

  it("only says Send Back when the work goes back", () => {
    expect(rejectActionLabel("completion")).toBe("Send Back");
    expect(rejectActionLabel("takeover")).toBe("Decline");
    expect(rejectActionLabel("takeover")).not.toBe("Send Back");
  });

  it("gives Withdraw to the requester alone (O8)", () => {
    expect(isRequester("alice", "alice")).toBe(true);
    expect(isRequester("alice", "bob")).toBe(false);
    expect(isRequester(null, "alice")).toBe(false);
    expect(isRequester("alice", "")).toBe(false);
  });
});
