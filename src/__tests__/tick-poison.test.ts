/**
 * One poison household must fail alone (P5, §9, §12).
 *
 * The failure is injected into `autoGenerateJobs` for a single household id
 * rather than provoked through bad data: the point under test is the tick's
 * isolation and retry protocol, not any particular way a query can go wrong.
 * Everything else in the module stays real, including the catch-up path.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold } from "./integration/fixtures";
import { runTick, MAX_ATTEMPTS } from "@/lib/tick";
import { addDaysToLocalDate, startOfLocalDay, todayIn } from "@/lib/schedule";

// Read inside the mock factory, which is hoisted above the imports.
const poison = vi.hoisted(() => ({ householdId: "" }));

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

const TZ = "America/New_York";

function noonOn(localDate: string, timezone = TZ): Date {
  return new Date(startOfLocalDay(localDate, timezone).getTime() + 12 * 60 * 60 * 1000);
}

async function slateWith(harness: TestHarness, name: string, taskName: string) {
  const slate = await harness.invokeHandler("/api/slates", "POST", {
    name,
    frequency: "daily",
    interval: 1,
  });
  expect(slate.status).toBe(201);
  const task = await harness.invokeHandler("/api/tasks", "POST", { name: taskName, points: 2 });
  await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: [task.body.id] },
    { slateId: slate.body.id },
  );
  return slate.body.id as string;
}

async function setCreatedDay(slateId: string, localDate: string): Promise<void> {
  await getDb()!
    .prepare(`UPDATE slates SET created_at = ? WHERE id = ?`)
    .run(`${localDate}T12:00:00.000Z`, slateId);
}

async function unitFor(householdId: string, localDate: string): Promise<any> {
  return (await getDb()!
    .prepare(`SELECT * FROM run_units WHERE household_id = ? AND local_date = ?`)
    .get(householdId, localDate)) as any;
}

async function jobCount(slateId: string): Promise<number> {
  const row = (await getDb()!
    .prepare(
      `SELECT count(*)::int AS n FROM jobs j JOIN lists l ON l.id = j.list_id WHERE l.slate_id = ?`,
    )
    .get(slateId)) as any;
  return row?.n ?? 0;
}

describe("a poison household fails alone", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("retries it with a backoff, fails it, then revives it next tick while the other household is served", async () => {
    const healthy = new TestHarness();
    await signInAndGetHousehold(healthy);
    const healthySlate = await slateWith(healthy, "Healthy", "Trash");

    const broken = new TestHarness();
    const { householdId: brokenHousehold } = await signInAndGetHousehold(
      broken,
      "poison@choretle.dev",
    );
    const brokenSlate = await slateWith(broken, "Broken", "Bins");
    poison.householdId = brokenHousehold;

    const day = todayIn(TZ);
    await setCreatedDay(healthySlate, addDaysToLocalDate(day, -3));
    await setCreatedDay(brokenSlate, addDaysToLocalDate(day, -3));
    const at = noonOn(day);

    const first = await runTick(at);
    // The good household is served; the bad one is recorded as retryable.
    expect(first.unitsDone).toBe(1);
    expect(first.unitsFailed).toBe(0);
    expect(await jobCount(healthySlate)).toBe(1);
    // The poison is injected into generation only, and the phases are isolated: a
    // failed sweep must not stop catch-up or retirement, so the broken household
    // still recovers the occurrence it missed. All-or-nothing here would mean one
    // malformed slate also skips auto-approval of submitted work.
    expect(await jobCount(brokenSlate)).toBe(1);

    const retrying = await unitFor(brokenHousehold, day);
    expect(retrying.status).toBe("pending");
    expect(retrying.attempts).toBe(1);
    expect(retrying.last_error).toContain("poison household");

    // The backoff keeps it out of the rest of this tick's work; the next ticks
    // spend the remaining attempts.
    await runTick(new Date(at.getTime() + 15 * 60 * 1000));
    await runTick(new Date(at.getTime() + 30 * 60 * 1000));

    const failed = await unitFor(brokenHousehold, day);
    expect(failed.status).toBe("failed");
    expect(failed.attempts).toBe(MAX_ATTEMPTS);
    expect(failed.last_error).toContain("poison household");

    // The healthy household is still fine. The poisoned one is revived for the
    // same day — `failed` ends an attempt sequence, not the day — so it gets one
    // fresh attempt per tick instead of silently losing every chore until
    // tomorrow, which is what a permanently-failed row used to mean.
    const later = await runTick(new Date(at.getTime() + 45 * 60 * 1000));
    expect(later.unitsPlanned).toBe(1);
    const revived = await unitFor(brokenHousehold, day);
    expect(revived.status).toBe("pending");
    expect(revived.attempts).toBe(1);
    expect(revived.last_error).toContain("poison household");
    expect(await jobCount(healthySlate)).toBe(1);
  });
});
