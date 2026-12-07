/**
 * P0 O3 audit: the tick's season-roll and unit-failure log lines must not carry
 * the household id. The failure text stays (retry/backoff tests rely on it);
 * only the identifier is dropped.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb } from "@/db";
import { signInAndGetHousehold } from "./integration/fixtures";
import { runTick } from "@/lib/tick";
import { expectNoIds } from "./helpers/o3Logs";

const poison = vi.hoisted(() => ({ householdId: "" }));

vi.mock("@/lib/logger.server", () => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/awards/close", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/awards/close")>();
  return {
    ...actual,
    ensureSeasonRoll: vi.fn(async () => {
      throw new Error("season roll exploded");
    }),
  };
});

vi.mock("@/lib/slateAutoGen", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/slateAutoGen")>();
  return {
    ...actual,
    autoGenerateJobs: vi.fn(async (householdId: string, localDate?: string, now?: Date) => {
      if (householdId === poison.householdId) throw new Error("poison household: generation exploded");
      return actual.autoGenerateJobs(householdId, localDate, now);
    }),
  };
});

import { error as logError } from "@/lib/logger.server";

describe("O3 tick log payloads", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  it("logs the season-roll failure without the household id", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    await runTick();

    const call = (logError as any).mock.calls.find(
      (c: unknown[]) => c[1] === "[tick] season roll failed",
    );
    expect(call).toBeTruthy();
    expectNoIds(call);
    expect(call[0]).toMatchObject({ err: "season roll exploded" });
  });

  it("logs a failed household unit without the household id or slate id", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const slate = await harness.invokeHandler("/api/slates", "POST", {
      name: "Poison slate",
      frequency: "daily",
      interval: 1,
    });
    expect(slate.status).toBe(201);
    const task = await harness.invokeHandler("/api/tasks", "POST", { name: "Trash", points: 2 });
    await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [task.body.id] },
      { slateId: slate.body.id },
    );
    poison.householdId = householdId;

    await runTick();

    const call = (logError as any).mock.calls.find(
      (c: unknown[]) => c[1] === "[tick] household unit failed",
    );
    expect(call).toBeTruthy();
    expectNoIds(call);
    expect(call[0]).toMatchObject({ attempts: 1, exhausted: false });
    // The failure reason survives; the slate id does not.
    expect(JSON.stringify(call[0])).not.toContain(slate.body.id);
    expect(JSON.stringify(call[0])).toContain("poison household");
  });
});
