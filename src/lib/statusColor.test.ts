/**
 * D12: status is communicated by colour, not text — green `todo`, orange
 * `doing`, sand `under_review`, coral `done`, gray `lost`. One map, so no
 * surface can paint a status differently or fall back to a default for one of
 * them.
 */
import { describe, it, expect } from "vitest";
import { JOB_STATUSES, STATUS_STYLES, isJobStatus, statusStyle } from "./statusColor";

describe("status colour map (D12)", () => {
  it("covers all five statuses, so no surface falls back to a default", () => {
    expect(Object.keys(STATUS_STYLES).sort()).toEqual([...JOB_STATUSES].sort());

    for (const status of JOB_STATUSES) {
      const style = STATUS_STYLES[status];
      expect(style.badge, `${status}.badge`).toBeTruthy();
      expect(style.dot, `${status}.dot`).toBeTruthy();
      expect(style.text, `${status}.text`).toBeTruthy();
      expect(style.label, `${status}.label`).toBeTruthy();
    }
  });

  it("paints the palette D12 names", () => {
    expect(STATUS_STYLES.todo.badge).toContain("emerald"); // green
    expect(STATUS_STYLES.doing.badge).toContain("orange"); // orange
    expect(STATUS_STYLES.under_review.badge).toContain("amber"); // sand
    expect(STATUS_STYLES.done.badge).toContain("coral"); // coral
    expect(STATUS_STYLES.lost.badge).toContain("ink/"); // gray
  });

  it("uses WCAG AA badge contrast classes", () => {
    expect(STATUS_STYLES.todo.badge).toBe("bg-emerald-700 text-white");
    expect(STATUS_STYLES.doing.badge).toBe("bg-orange-700 text-white");
    expect(STATUS_STYLES.under_review.badge).toBe("bg-amber-200 text-ink");
    expect(STATUS_STYLES.done.badge).toBe("bg-coral text-white");
    expect(STATUS_STYLES.lost.badge).toContain("ink/");
    expect(STATUS_STYLES.lost.badge).toContain("text-ink-muted");
  });

  it("gives every status a distinct pill, so two statuses can never look alike", () => {
    const badges = JOB_STATUSES.map((status) => STATUS_STYLES[status].badge);
    expect(new Set(badges).size).toBe(JOB_STATUSES.length);
  });

  it("resolves a status wherever a colour is needed, and stays defined for junk", () => {
    expect(statusStyle("lost")).toEqual(STATUS_STYLES.lost);
    expect(statusStyle("under_review").badge).toBe(STATUS_STYLES.under_review.badge);
    expect(statusStyle("banana").badge).toBeTruthy();
    expect(isJobStatus("lost")).toBe(true);
    expect(isJobStatus("expired")).toBe(false);
  });

  it("uses one name for expired work (D9)", () => {
    expect(STATUS_STYLES.lost.label).toBe("Lost");
    for (const status of JOB_STATUSES) {
      expect(STATUS_STYLES[status].label.toLowerCase()).not.toContain("expired");
      expect(STATUS_STYLES[status].label.toLowerCase()).not.toContain("stale");
    }
  });
});
