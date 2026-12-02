import { describe, expect, it } from "vitest";
import { OWNER_RELEASE_LABEL, takeoverBoardMarker, takeoverRequestPrompt } from "./reviewCopy";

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
