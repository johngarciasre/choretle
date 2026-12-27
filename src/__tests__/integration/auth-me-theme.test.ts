import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./harness";
import { resetDb } from "@/db";

describe("GET /api/auth/me household theme and timezone", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("returns default householdTheme=coral and householdTimezone=America/Los_Angeles", async () => {
    const harness = new TestHarness();
    await harness.signIn("theme-default@choretle.dev");

    const me = await harness.invokeHandler("/api/auth/me", "GET");
    expect(me.status).toBe(200);
    expect(me.body.householdTheme).toBe("coral");
    expect(me.body.householdTimezone).toBe("America/Los_Angeles");
  });

  it("reflects updated household theme and timezone from PUT /api/household/[householdId]", async () => {
    const harness = new TestHarness();
    await harness.signIn("theme-update@choretle.dev");
    const initial = await harness.invokeHandler("/api/auth/me", "GET");
    const householdId = initial.body.householdId as string;

    const updated = await harness.invokeHandler(
      "/api/household/[householdId]",
      "PUT",
      { theme: "teal", timezone: "America/New_York" },
      { householdId },
    );
    expect(updated.status).toBe(200);

    const after = await harness.invokeHandler("/api/auth/me", "GET");
    expect(after.status).toBe(200);
    expect(after.body.householdTheme).toBe("teal");
    expect(after.body.householdTimezone).toBe("America/New_York");
  });
});
