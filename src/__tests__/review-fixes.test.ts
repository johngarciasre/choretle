/**
 * Regressions for the P3/P4 review. Each case is one way the generator could
 * quietly do the wrong thing to a real household.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold, addHouseholdMember, createListFixture, clearGeneratedLists } from "./integration/fixtures";
import { autoGenerateJobs, generateForSlateDay, tasksForDay } from "@/lib/slateAutoGen";
import { completeJob } from "@/lib/jobCompletion";
import { markLostJobs } from "@/lib/retirement";
import { activeRotations } from "@/lib/rotation";
import { addDaysToLocalDate, calendarDateOf, startOfLocalDay, todayIn } from "@/lib/schedule";

/** The fixture household is America/New_York; anchor on its next Tuesday. */
function nextTuesday(): string {
  let day = addDaysToLocalDate(todayIn("America/New_York"), 2);
  while (calendarDateOf(day).getDay() !== 2) {
    day = addDaysToLocalDate(day, 1);
  }
  return day;
}

// Derived from the anchor so the week never falls behind the machine's clock.
const TUE = nextTuesday();
const WED = addDaysToLocalDate(TUE, 1);
const THU = addDaysToLocalDate(TUE, 2);
const FRI = addDaysToLocalDate(TUE, 3);

async function slateWith(
  harness: TestHarness,
  body: Record<string, unknown>,
  taskNames: string[],
) {
  const slate = await harness.invokeHandler("/api/slates", "POST", {
    name: "Slate",
    frequency: "daily",
    interval: 1,
    ...body,
  });
  expect(slate.status).toBe(201);
  // `shouldGenerateList` floors a day at the slate's UTC creation day. A slate
  // created just after UTC midnight would otherwise be "after" the household's
  // still-current local day, so pin it to that day's UTC midnight.
  await getDb()!
    .prepare(`UPDATE slates SET created_at = ? WHERE id = ?`)
    .run(startOfLocalDay(todayIn("America/New_York"), "UTC").toISOString(), slate.body.id);

  const taskIds: string[] = [];
  for (const name of taskNames) {
    const task = await harness.invokeHandler("/api/tasks", "POST", { name, points: 2 });
    taskIds.push(task.body.id);
  }
  await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: taskIds },
    { slateId: slate.body.id },
  );

  // P6: that PUT reconciles today's list. These cases name their own days, so
  // the slate starts with no list at all.
  await clearGeneratedLists(slate.body.id);

  return { slateId: slate.body.id as string, taskIds };
}

async function jobStatus(jobId: string): Promise<string> {
  return ((await getDb()!.prepare(`SELECT status FROM jobs WHERE id = ?`).get(jobId)) as any).status;
}

describe("per-task schedules read the day key's calendar fields", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("a Tuesday-only task is not filtered against Monday on a non-UTC host", async () => {
    // The bug this pins: `shouldGenerateOnDate` reads `getDay()`, which is
    // process-local. Handing it the day's UTC midnight makes 2026-12-01 look
    // like Monday anywhere west of UTC, so the task would vanish from Tuesday
    // and appear on Wednesday.
    const calendar = calendarDateOf(TUE);
    expect(calendar.getDay()).toBe(2); // Tuesday, whatever the host timezone

    const tasks = [
      { taskId: "t1", slateTaskId: "st1", taskSchedule: JSON.stringify({ type: "weekly", daysOfWeek: [2], interval: 1 }) },
    ];
    expect(tasksForDay(tasks, calendarDateOf(TUE))).toHaveLength(1);
    expect(tasksForDay(tasks, calendarDateOf(WED))).toHaveLength(0);

    // The whole path, not just the helper.
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWith(harness, { name: "Tuesday only" }, ["Bins"]);
    await getDb()!
      .prepare(`UPDATE tasks SET schedule = ? WHERE id = ?`)
      .run(JSON.stringify({ type: "weekly", daysOfWeek: [2], interval: 1 }), taskIds[0]);

    expect((await generateForSlateDay(slateId, householdId, TUE)).created).toHaveLength(1);
    expect((await generateForSlateDay(slateId, householdId, WED)).created).toHaveLength(0);
  });
});

describe("generation targets the present, never the future", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("refuses a day after the household's today, so today's work is not retired", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Dishes"]);

    const today = todayIn("America/New_York"); // the fixture household's zone
    expect(await autoGenerateJobs(householdId, today)).toHaveLength(1);

    // Tomorrow is not a tick target (D8). Creating it would close today's list
    // and turn today's unfinished chores into `lost` in the same breath.
    expect(await autoGenerateJobs(householdId, addDaysToLocalDate(today, 1))).toHaveLength(0);
    const lists = (await getDb()!
      .prepare(`SELECT count(*)::int AS n FROM lists WHERE slate_id = ?`)
      .get(slateId)) as any;
    expect(lists.n).toBe(1);

    // And today's work survives the retirement pass that follows generation.
    expect((await markLostJobs(householdId, today)).lost).toBe(0);
  });
});

describe("a lost job is terminal, including for payout", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("completeJob refuses a lost job and pays nothing", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Daily" }, ["Wash car"]);
    await harness.invokeHandler("/api/rotations", "POST", { slateId, userId });
    // Casting reconciles *today*, recreating today's list; this case builds its
    // own day, so start from no list and generate for a day that is still ahead.
    await clearGeneratedLists(slateId);
    const day = addDaysToLocalDate(todayIn("America/New_York"), 1);

    const created = await generateForSlateDay(slateId, householdId, day);
    const jobId = created.created[0].id;

    await getDb()!.prepare(`UPDATE jobs SET status = 'lost' WHERE id = ?`).run(jobId);

    const result = await completeJob(jobId, userId);
    expect(result.firstCompletion).toBe(false);
    expect(result.pointsAwarded).toBe(0);
    expect(await jobStatus(jobId)).toBe("lost");

    const points = (await getDb()!
      .prepare(`SELECT points_total FROM memberships WHERE user_id = ? AND household_id = ?`)
      .get(userId, householdId)) as any;
    expect(points.points_total).toBe(0);
  });
});

describe("the one-off window is measured in day keys", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("retires on day 4 in a household east of UTC, not day 5", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await getDb()!.prepare(`UPDATE households SET timezone = 'Asia/Tokyo' WHERE id = ?`).run(householdId);

    const created = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Take out the trash",
      dueDate: `${TUE}T00:00:00.000Z`,
    });
    const jobId = created.body.id;

    expect((await markLostJobs(householdId, THU)).lost).toBe(0);
    // Tuesday + 3 days is Friday. Tokyo's local midnight is 15:00Z the day
    // before, which is why the comparison must not subtract instants.
    expect((await markLostJobs(householdId, FRI)).lost).toBe(1);
    expect(await jobStatus(jobId)).toBe("lost");
  });
});

describe("duplicate rotation rows do not change the cast", () => {
  it("activeRotations keeps one row per person, matching the generator", () => {
    const rotations = [
      { id: "r1", slateId: "s", userId: "A", order: 0, holdsFor: 1, isActive: true },
      { id: "r2", slateId: "s", userId: "A", order: 1, holdsFor: 1, isActive: true },
      { id: "r3", slateId: "s", userId: "B", order: 2, holdsFor: 1, isActive: true },
    ];
    // Two rows for one person are legal; they must not make the cast length 3.
    expect(activeRotations(rotations, "s").map((r) => r.userId)).toEqual(["A", "B"]);
  });
});

describe("a dead slate's completed list still closes", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("closes an all-done list whose slate was deleted", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Doomed" }, ["Trash"]);
    await harness.invokeHandler("/api/rotations", "POST", { slateId, userId });
    // Casting reconciles *today*, recreating today's list; this case builds its
    // own day, so start from no list and generate for a day that is still ahead.
    await clearGeneratedLists(slateId);
    const day = addDaysToLocalDate(todayIn("America/New_York"), 1);

    const created = await generateForSlateDay(slateId, householdId, day);
    const jobId = created.created[0].id;
    await completeJob(jobId, userId); // fully completed: no open job to report
    expect(await jobStatus(jobId)).toBe("done");

    const removed = await harness.invokeHandler("/api/slates/[slateId]", "DELETE", {}, { slateId });
    expect([200, 204]).toContain(removed.status);

    await markLostJobs(householdId, addDaysToLocalDate(day, 1));

    const list = (await getDb()!
      .prepare(`SELECT status FROM lists WHERE slate_id = ?`)
      .get(slateId)) as any;
    expect(list.status).toBe("closed");
  });

  it("leaves the hidden one-off list alone", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await harness.invokeHandler("/api/jobs", "POST", { name: "Sweep", dueDate: `${TUE}T00:00:00.000Z` });

    await markLostJobs(householdId, WED);

    const oneOff = (await getDb()!
      .prepare(`SELECT status FROM lists WHERE household_id = ? AND period = 'one-off'`)
      .get(householdId)) as any;
    expect(oneOff.status).toBe("active");
  });
});

describe("fixtures still describe real lists", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("a list stamped mid-day is still 'that day' for the daily report", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    // Mid-day inside the household local day's UTC window, not the window's
    // start: that is what "stamped mid-day" means, and it stays rollover-safe.
    const dayStart = startOfLocalDay(todayIn("America/New_York"), "UTC");
    const listId = await createListFixture(householdId, new Date(dayStart.getTime() + 12 * 60 * 60 * 1000));
    const job = await harness.invokeHandler("/api/jobs", "POST", {
      listId,
      name: "Sweep",
      points: 1,
      assignedTo: userId,
    });

    const res = await harness.invokeHandler("/api/reports?type=daily", "GET");
    expect(res.body.jobs.map((j: any) => j.id)).toContain(job.body.id);
  });
});
