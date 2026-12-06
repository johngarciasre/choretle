import { describe, expect, it } from "vitest";
import {
  OWNER_RELEASE_LABEL,
  completionReviewActions,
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

describe("under_review actions on the job page", () => {
  const pending = { requestedBy: "kid" };

  it("gives an approver who did the work Withdraw, not a button that 403s", () => {
    // The regression: this caller saw only "Waiting for someone to review",
    // with no button at all. §6 refuses *every* decision from the assignee, so
    // granting Send Back here would render a button the reviews route rejects;
    // their own lever is Withdraw (O8).
    const actions = completionReviewActions({
      canApprove: true,
      userId: "parent",
      assignedTo: "parent",
      pending: { requestedBy: "parent" },
    });
    expect(actions.canApprove).toBe(false);
    expect(actions.canSendBack).toBe(false);
    expect(actions.canWithdraw).toBe(true);
    expect(actions.showWaiting).toBe(false);
  });

  it("never offers Send Back to the assignee, only to another approver", () => {
    // Pins the §6 rule the reviews endpoint enforces for both decisions.
    const own = completionReviewActions({
      canApprove: true,
      userId: "parent",
      assignedTo: "parent",
      pending: { requestedBy: "parent" },
    });
    expect(own.canSendBack).toBe(false);
    const other = completionReviewActions({
      canApprove: true,
      userId: "parent",
      assignedTo: "kid",
      pending,
    });
    expect(other.canSendBack).toBe(true);
  });

  it("gives an ordinary approver both Approve and Send Back", () => {
    const actions = completionReviewActions({
      canApprove: true,
      userId: "parent",
      assignedTo: "kid",
      pending,
    });
    expect(actions).toMatchObject({
      canApprove: true,
      canSendBack: true,
      canWithdraw: false,
      showWaiting: false,
    });
  });

  it("gives the submitter Withdraw and nothing else", () => {
    const actions = completionReviewActions({
      canApprove: false,
      userId: "kid",
      assignedTo: "kid",
      pending,
    });
    expect(actions).toMatchObject({
      canApprove: false,
      canSendBack: false,
      canWithdraw: true,
      showWaiting: false,
    });
  });

  it("withholds Approve on a legacy unassigned job from its own submitter", () => {
    // The reviews route refuses this too (`!assigned_to && requested_by ===
    // userId`), so the page must not offer a button that 403s.
    const actions = completionReviewActions({
      canApprove: true,
      userId: "parent",
      assignedTo: null,
      pending: { requestedBy: "parent" },
    });
    expect(actions.canApprove).toBe(false);
    // §6 refuses a decision from the asker here too, so no Send Back.
    expect(actions.canSendBack).toBe(false);
    // Their own lever is Withdraw, so it is not a dead-end.
    expect(actions.canWithdraw).toBe(true);
    expect(actions.showWaiting).toBe(false);
  });

  it("still lets an approver approve another person's unassigned submission", () => {
    const actions = completionReviewActions({
      canApprove: true,
      userId: "parent",
      assignedTo: null,
      pending: { requestedBy: "kid" },
    });
    expect(actions.canApprove).toBe(true);
  });

  it("shows the waiting line only when the viewer can do nothing", () => {
    const bystander = completionReviewActions({
      canApprove: false,
      userId: "other-kid",
      assignedTo: "kid",
      pending,
    });
    expect(bystander.showWaiting).toBe(true);
  });

  it("never shows the waiting line for an under_review job with no pending row", () => {
    // The old page printed it regardless, promising a review that did not exist.
    const actions = completionReviewActions({
      canApprove: false,
      userId: "kid",
      assignedTo: "kid",
      pending: null,
    });
    expect(actions).toEqual({
      canApprove: false,
      canSendBack: false,
      canWithdraw: false,
      showWaiting: false,
    });
  });
});
