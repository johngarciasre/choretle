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

describe("renderNotification auto_approval_digest", () => {
  it("renders a singular digest for one chore", () => {
    const rendered = renderNotification("auto_approval_digest", {
      count: 1,
      localDate: "2026-12-06",
    });
    expect(rendered.title).toBe("Chores auto-approved");
    expect(rendered.body).toContain("1 submitted chore was auto-approved");
    expect(rendered.body).toContain("on Dec 6");
    expect(rendered.body).toContain("nobody reviewed it in time");
    expect(rendered.body).not.toContain("today");
    expect(rendered.href).toBe("/dashboard");
  });

  it("renders a plural digest with the count and the cause", () => {
    const rendered = renderNotification("auto_approval_digest", {
      count: 3,
      localDate: "2026-12-06",
    });
    expect(rendered.body).toContain("3 submitted chores were auto-approved");
    expect(rendered.body).toContain("on Dec 6");
    expect(rendered.body).toContain("nobody reviewed them in time");
    expect(rendered.body).not.toContain("today");
    expect(rendered.href).toBe("/dashboard");
  });

  it("falls back to a dateless sentence for a malformed day key", () => {
    const rendered = renderNotification("auto_approval_digest", {
      count: 1,
      localDate: "not-a-day",
    });
    expect(rendered.body).toBe(
      "1 submitted chore was auto-approved because nobody reviewed it in time.",
    );
  });
});

describe("renderNotification season_closed", () => {
  it("names the season, its date range, the champion and the ceremony link", () => {
    const rendered = renderNotification("season_closed", {
      periodId: "ap-season-3",
      seasonNumber: 3,
      startsOn: "2026-03-02",
      endsOn: "2026-03-15",
      championName: "Ann",
    });

    expect(rendered.title).toBe("Season 3 has ended");
    expect(rendered.body).toBe(
      "The season ran from Mar 2 to Mar 15. Ann took first place.",
    );
    expect(rendered.href).toBe("/seasons/ap-season-3/ceremony");
  });

  it("says there was no champion when the household had no members", () => {
    const rendered = renderNotification("season_closed", {
      periodId: "ap-empty",
      seasonNumber: 1,
      startsOn: "2026-01-05",
      endsOn: "2026-01-18",
      championName: null,
    });

    expect(rendered.body).toBe(
      "The season ran from Jan 5 to Jan 18. No champion this season.",
    );
    expect(rendered.href).toBe("/seasons/ap-empty/ceremony");
  });

  it("falls back to a dateless sentence for malformed day keys", () => {
    const rendered = renderNotification("season_closed", {
      periodId: "ap-bad",
      seasonNumber: 2,
      startsOn: "not-a-day",
      endsOn: "2026-13-40",
      championName: null,
    });

    expect(rendered.body).toBe("The season has ended. No champion this season.");
  });
});

describe("renderNotification coupon_awarded", () => {
  it("names the coupon and links the profile", () => {
    const rendered = renderNotification("coupon_awarded", {
      couponId: "cp-1",
      kind: "unicorn_time",
      label: "30-minute Unicorn Time",
    });

    expect(rendered.title).toBe("You earned a coupon");
    expect(rendered.body).toBe("You received 30-minute Unicorn Time.");
    expect(rendered.href).toBe("/profile");
  });

  it("uses the coupon label for leader appreciation too", () => {
    const rendered = renderNotification("coupon_awarded", {
      couponId: "cp-2",
      kind: "leader_appreciation",
      label: "30-minute Leader Appreciation",
    });

    expect(rendered.body).toBe("You received 30-minute Leader Appreciation.");
  });
});
