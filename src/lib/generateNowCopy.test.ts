import { describe, expect, it } from "vitest";
import { formatGenerateNowMessage } from "./generateNowCopy";

describe("formatGenerateNowMessage", () => {
  it("always reports created chores and includes the tick's other counts", () => {
    expect(
      formatGenerateNowMessage({
        jobsCreated: 1,
        jobsLost: 2,
        jobsAutoDone: 3,
        takeoversExpired: 4,
      }),
    ).toBe("1 chore created · 2 retired · 3 auto-approved · 4 takeovers expired");
  });

  it("omits zero counts other than created", () => {
    expect(formatGenerateNowMessage({ jobsCreated: 0 })).toBe("0 chores created");
    expect(formatGenerateNowMessage({ jobsCreated: 2, takeoversExpired: 1 })).toBe(
      "2 chores created · 1 takeover expired",
    );
  });

  it("ignores non-numeric fields", () => {
    expect(formatGenerateNowMessage({ jobsCreated: 3, takeoversExpired: "1" })).toBe(
      "3 chores created",
    );
  });
});
