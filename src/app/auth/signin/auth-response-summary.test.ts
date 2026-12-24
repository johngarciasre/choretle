import { describe, it, expect } from "vitest";
import { summarizeAuthResponse } from "./auth-response-summary";

describe("summarizeAuthResponse (O3: no identifiers in client logs)", () => {
  it("drops email, userId and householdId from the logged summary", () => {
    const summary = summarizeAuthResponse(200, {
      ok: true,
      userId: "user-secret",
      email: "person@example.com",
      role: "parent",
      householdId: "household-secret",
    });

    expect(summary).toEqual({
      ok: true,
      status: 200,
      role: "parent",
      hasHousehold: true,
      hasError: false,
    });
    const logged = JSON.stringify(summary);
    expect(logged).not.toContain("user-secret");
    expect(logged).not.toContain("person@example.com");
    expect(logged).not.toContain("household-secret");
  });

  it("keeps failures non-identifying", () => {
    const summary = summarizeAuthResponse(401, { error: "Invalid email or password" });
    expect(summary).toEqual({
      ok: false,
      status: 401,
      role: null,
      hasHousehold: false,
      hasError: true,
    });
  });
});
