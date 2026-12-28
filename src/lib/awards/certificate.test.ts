/**
 * Printable certificate renderer (seasons & awards plan S10/S11): pure HTML,
 * escaped names, net headline + running balance, every award variant.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderCertificateHtml, type CertificateData } from "./certificate";

function data(overrides: Partial<CertificateData> = {}): CertificateData {
  return {
    householdName: "The Lovelaces",
    memberName: "Ada",
    seasonIndex: 3,
    startsOn: "2026-03-02",
    endsOn: "2026-03-15",
    netPoints: 42,
    tasksCompleted: 7,
    awards: ["champion", "participation"],
    runningBalance: 128,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("renderCertificateHtml", () => {
  it("returns a standalone portrait document with print CSS and no clock read", () => {
    const clock = vi.spyOn(Date, "now");
    const html = renderCertificateHtml(data());
    expect(clock).not.toHaveBeenCalled();
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain("A4 portrait");
    expect(html).toContain("@media print");
    // Deterministic: no Date.now / new Date leaked into the output.
    expect(renderCertificateHtml(data())).toBe(html);
  });

  it("escapes every interpolated household and member string", () => {
    const html = renderCertificateHtml(
      data({
        householdName: 'A & B <Home> "North"',
        memberName: "O'Brien <Kid>",
      }),
    );
    expect(html).toContain("A &amp; B &lt;Home&gt; &quot;North&quot;");
    expect(html).toContain("O&#39;Brien &lt;Kid&gt;");
    expect(html).not.toContain("<Home>");
    expect(html).not.toContain("<Kid>");
  });

  it("shows the season net as the headline and the running balance as secondary", () => {
    const html = renderCertificateHtml(data({ netPoints: 42, runningBalance: 128 }));
    expect(html).toMatch(/class="headline">42</);
    expect(html).toContain("Running balance: 128 points");
    expect(html).toContain("Season 3");
    expect(html).toContain("2026-03-02 – 2026-03-15");
    expect(html).toContain("7 tasks completed");
  });

  it("omits only the running balance line when the balance is null", () => {
    const html = renderCertificateHtml(data({ netPoints: 42, runningBalance: null }));
    expect(html).not.toContain("Running balance");
    expect(html).toMatch(/class="headline">42</);
    expect(html).toContain("Season 3");
    expect(html).toContain("7 tasks completed");
    expect(html).toContain("Gold — Season Champion");
  });

  it("renders every distinct award variant a member can hold", () => {
    const html = renderCertificateHtml(
      data({
        awards: ["champion", "runner_up", "third_place", "unicorn", "participation"],
      }),
    );
    expect(html).toContain("Gold — Season Champion");
    expect(html).toContain("Silver — Runner-up");
    expect(html).toContain("Bronze — Third Place");
    expect(html).toContain("Unicorn — Most Management Points");
    expect(html).toContain("Participation");
    expect(html).toContain("award-gold");
    expect(html).toContain("award-silver");
    expect(html).toContain("award-bronze");
    expect(html).toContain("award-unicorn");
  });

  it("lists a multi-award member's awards without duplicates", () => {
    const html = renderCertificateHtml(
      data({ awards: ["champion", "unicorn", "champion"] }),
    );
    expect(html).toContain("Gold — Season Champion");
    expect(html).toContain("Unicorn — Most Management Points");
    // One <li> per distinct award, even when the snapshot repeats one.
    expect(html.match(/<li class="award/g)).toHaveLength(2);
  });

  it("uses Choretle AA palette, responsive max-width sheet, and a no-print toolbar button", () => {
    const html = renderCertificateHtml(data());
    expect(html).toContain("max-width: 210mm");
    expect(html).toContain("#FFF8EC");
    expect(html).toContain("#2D234E");
    expect(html).toContain("no-print");
    expect(html).toContain("window.print()");
  });
});
