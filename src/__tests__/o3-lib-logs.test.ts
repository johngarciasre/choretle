/**
 * P0 O3 audit: server log payloads must never carry user/household/resource ids,
 * and a raw pg error object must never be logged (its `detail` can contain an id).
 *
 * These cases mock the logger and drive the library function whose catch/refusal
 * path leaks. Each fails if the id field comes back.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { TestHarness } from "./integration/harness";
import { getDb, resetDb } from "@/db";
import { signInAndGetHousehold, clearGeneratedLists } from "./integration/fixtures";
import { todayIn, startOfLocalDay } from "@/lib/schedule";
import { publishNotification } from "@/lib/notifications/notify";
import { completeJob } from "@/lib/jobCompletion";
import { reconcileOrNone } from "@/lib/reconcile";
import { autoGenerateJobs, GenerationError } from "@/lib/slateAutoGen";
import { poisonedPgError, poisonQuery, expectNoIds } from "./helpers/o3Logs";

vi.mock("@/lib/logger.server", () => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/review", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/review")>();
  return {
    ...actual,
    resolvePendingReviewsForCompletedJob: vi.fn(async () => {
      throw new Error("review cleanup exploded");
    }),
  };
});

import { error as logError, warn as logWarn, info as logInfo } from "@/lib/logger.server";

const TZ = "America/New_York";

async function slateWithTask(harness: TestHarness, householdId: string) {
  const slate = await harness.invokeHandler("/api/slates", "POST", {
    name: "Kitchen",
    frequency: "daily",
    interval: 1,
  });
  expect(slate.status).toBe(201);
  // `shouldGenerateList` floors eligibility at the slate's UTC creation day;
  // pin `created_at` to local midnight so tests stay deterministic after 00:00 UTC.
  const hhToday = todayIn("America/Los_Angeles");
  await getDb()
    .prepare(`UPDATE slates SET created_at = ? WHERE id = ?`)
    .run(startOfLocalDay(hhToday, "America/Los_Angeles").toISOString(), slate.body.id);
  const task = await harness.invokeHandler("/api/tasks", "POST", { name: "Dishes", points: 2 });
  await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: [task.body.id] },
    { slateId: slate.body.id },
  );
  return { slateId: slate.body.id as string, householdId };
}

describe("O3 library log payloads", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("notify logs an unknown type without the household id", async () => {
    const result = await publishNotification({
      householdId: "household-secret",
      type: "does_not_exist" as any,
      payload: {},
      audience: { kind: "household" },
    });

    expect(result.published).toBe(false);
    expect(logWarn).toHaveBeenCalledTimes(1);
    expectNoIds((logWarn as any).mock.calls[0]);
    expect((logWarn as any).mock.calls[0]).toHaveLength(1);
  });

  it("notify logs an invalid payload without the household id", async () => {
    const result = await publishNotification({
      householdId: "household-secret",
      type: "season_closed",
      payload: {},
      audience: { kind: "household" },
    });

    expect(result.published).toBe(false);
    expect(logWarn).toHaveBeenCalledTimes(1);
    expectNoIds((logWarn as any).mock.calls[0]);
    expect((logWarn as any).mock.calls[0]).toHaveLength(1);
  });

  it("reconcile logs a changed day without slate/household ids", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTask(harness, householdId);
    // The PUT already reconciled today's list. Clear it so this call re-creates
    // the work and reaches the "list changed" log line.
    await clearGeneratedLists(slateId);
    vi.clearAllMocks();

    const summary = await reconcileOrNone(householdId, slateId);
    expect(summary?.added ?? 0).toBeGreaterThan(0);

    expect(logInfo).toHaveBeenCalledTimes(1);
    expectNoIds((logInfo as any).mock.calls[0]);
  });

  it("reconcile logs a failure without slate/household ids", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTask(harness, householdId);

    const restore = poisonQuery(/SELECT \* FROM slates WHERE id =/, poisonedPgError());
    try {
      const summary = await reconcileOrNone(householdId, slateId);
      expect(summary).toBeNull();
    } finally {
      restore();
    }

    expect(logError).toHaveBeenCalledTimes(1);
    expectNoIds((logError as any).mock.calls[0]);
  });

  it("autoGenerateJobs drops the slate id from the thrown failure text", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWithTask(harness, householdId);

    const restore = poisonQuery(/SELECT \* FROM lists WHERE slate_id =/, poisonedPgError());
    let thrown: unknown;
    try {
      await autoGenerateJobs(householdId, todayIn(TZ));
    } catch (err) {
      thrown = err;
    } finally {
      restore();
    }

    expect(thrown).toBeInstanceOf(GenerationError);
    expect((thrown as Error).message).not.toContain(slateId);
    expect((thrown as Error).message).toContain("duplicate key value violates unique constraint");
    expect(logError).toHaveBeenCalledTimes(1);
    expectNoIds((logError as any).mock.calls[0]);
  });

  it("jobCompletion refuses an unassigned job without logging the job id", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const created = await harness.invokeHandler("/api/jobs", "POST", { name: "Loose chore", points: 3 });
    expect(created.status).toBe(200);

    const result = await completeJob(created.body.id, null);
    expect(result.firstCompletion).toBe(false);

    expect(logError).toHaveBeenCalledTimes(1);
    expectNoIds((logError as any).mock.calls[0]);
    expect((logError as any).mock.calls[0]).toHaveLength(1);
  });

  it("jobCompletion logs a failed O7 cleanup without the job id", async () => {
    const harness = new TestHarness();
    const { userId } = await signInAndGetHousehold(harness);
    const created = await harness.invokeHandler("/api/jobs", "POST", { name: "Assigned chore", points: 3 });
    expect(created.status).toBe(200);

    await completeJob(created.body.id, userId);

    expect(logError).toHaveBeenCalledTimes(1);
    expectNoIds((logError as any).mock.calls[0]);
    expect((logError as any).mock.calls[0][0]).toMatchObject({ err: "Error: review cleanup exploded" });
  });
});
