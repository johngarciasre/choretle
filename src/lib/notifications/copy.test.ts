import { describe, expect, it } from "vitest";
import { renderNotification } from "./copy";

function render(reason: "superseded" | "slate_inactive" | "stale", points = 5) {
  return renderNotification("job_auto_approved", {
    jobId: "job-42",
    jobName: "Wash the dishes",
    points,
    reason,
  });
}

describe("renderNotification job_auto_approved", () => {
  it("names the chore, the points and the job link", () => {
    const rendered = render("stale");
    expect(rendered.title).toBe("Chore approved!");
    expect(rendered.body).toContain("Wash the dishes");
    expect(rendered.body).toContain("5 points");
    expect(rendered.href).toBe("/jobs/job-42");
  });

  it("uses a distinct, reason-specific cause for each reason", () => {
    const superseded = render("superseded");
    const slateInactive = render("slate_inactive");
    const stale = render("stale");

    expect(superseded.body).toContain("a newer version of the chore replaced it");
    expect(slateInactive.body).toContain("the chore's plan is no longer active");
    expect(stale.body).toContain("it waited too long to be reviewed");

    expect(new Set([superseded.body, slateInactive.body, stale.body]).size).toBe(3);
  });

  it("uses the singular for one point and still links the job", () => {
    const rendered = render("superseded", 1);
    expect(rendered.body).toContain("1 point");
    expect(rendered.body).not.toContain("1 points");
    expect(rendered.href).toBe("/jobs/job-42");
  });
});
