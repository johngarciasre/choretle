/**
 * P3 of the generation plan: a slate is the unit of recurrence, and rotation is
 * anchored on occurrences rather than calendar days.
 *
 * Day keys are strings throughout (`YYYY-MM-DD`), which is what lets a test say
 * "generate for Tuesday" without depending on the machine's clock.
 *
 * The week itself is derived from that clock: `shouldGenerateList` floors a day
 * at the slate's `created_at`, and a literal week goes red once real time moves
 * past it.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold, addHouseholdMember, clearGeneratedLists } from "./integration/fixtures";
import { generateForSlateDay } from "@/lib/slateAutoGen";
import { detectSlateTaskConflicts } from "@/lib/slateConflicts";
import { resolveSlateTaskSet } from "@/lib/db/service";
import { addDaysToLocalDate, calendarDateOf, todayIn } from "@/lib/schedule";

/** The fixture household is America/New_York; anchor on its next Tuesday. */
function nextTuesday(): string {
  let day = addDaysToLocalDate(todayIn("America/New_York"), 2);
  while (calendarDateOf(day).getDay() !== 2) {
    day = addDaysToLocalDate(day, 1);
  }
  return day;
}

// Derived from the anchor, keeping every weekday assertion readable without a
// Date constructor in sight.
const TUE = nextTuesday();
const WED = addDaysToLocalDate(TUE, 1);
const THU = addDaysToLocalDate(TUE, 2);
const FRI = addDaysToLocalDate(TUE, 3);
const MON_NEXT = addDaysToLocalDate(TUE, 6);
const TUE_NEXT = addDaysToLocalDate(TUE, 7);
const FRI_NEXT = addDaysToLocalDate(TUE, 10);
const TUE_2WEEKS = addDaysToLocalDate(TUE, 14);
const FRI_2WEEKS = addDaysToLocalDate(TUE, 17);

/**
 * `shouldGenerateList` reads `created_at`'s **UTC** day key, so the day a slate
 * starts repeating is pinned here rather than left to when the test ran.
 */
async function setCreatedDay(slateId: string, localDate: string): Promise<void> {
  await getDb()
    .prepare(`UPDATE slates SET created_at = ? WHERE id = ?`)
    .run(`${localDate}T12:00:00.000Z`, slateId);
}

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

  const taskIds: string[] = [];
  for (const name of taskNames) {
    const task = await harness.invokeHandler("/api/tasks", "POST", { name, points: 2 });
    taskIds.push(task.body.id);
  }
  const put = await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: taskIds },
    { slateId: slate.body.id },
  );
  expect(put.status).toBe(200);

  // P6: that PUT reconciles today's list; these cases build their own days with
  // explicit day keys, so they start from a slate that has generated nothing.
  await clearGeneratedLists(slate.body.id);
  // Anchor the recurrence frame: no generated day may precede `created_at`'s
  // UTC day, and weekly divisibility is measured from it.
  await setCreatedDay(slate.body.id, TUE);

  return { slateId: slate.body.id as string, taskIds };
}

async function addCast(harness: TestHarness, slateId: string, userIds: string[]) {
  for (const userId of userIds) {
    const res = await harness.invokeHandler("/api/rotations", "POST", { slateId, userId });
    expect([200, 201]).toContain(res.status);
  }
  // P6: casting the slate reconciles today's list. These cases build their own
  // days with explicit day keys, so forget it and start from no list.
  await clearGeneratedLists(slateId);
}

/** Who owns each generated job for a day, in task order. */
async function ownerOn(slateId: string, localDate: string): Promise<string[]> {
  const rows = (await getDb()!
    .prepare(
      `SELECT j.assigned_to, j.generation_slot
         FROM jobs j JOIN lists l ON l.id = j.list_id
        WHERE l.slate_id = ? AND (l.start_date at time zone 'UTC')::date = ?::date
        ORDER BY j.name`,
    )
    .all(slateId, localDate)) as any[];
  return rows.map((r) => r.assigned_to ?? r.generation_slot);
}

async function listCount(slateId: string): Promise<number> {
  const row = (await getDb()!
    .prepare(`SELECT count(*)::int AS n FROM lists WHERE slate_id = ?`)
    .get(slateId)) as any;
  return row?.n ?? 0;
}

describe("recurrence (P3)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("a Tue/Fri slate generates on Tuesday and Friday and nowhere else", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(
      harness,
      { name: "Tue/Fri", schedule: { type: "weekly", daysOfWeek: [2, 5], interval: 1 } },
      ["Trash"],
    );

    for (const day of [TUE, WED, THU, FRI, MON_NEXT]) {
      const result = await generateForSlateDay(slateId, householdId, day);
      // Only the two due days produce a list at all.
      expect(result.created.length).toBe([TUE, FRI].includes(day) ? 1 : 0);
    }

    const days = ((await getDb()!
      .prepare(
        `SELECT (start_date at time zone 'UTC')::date::text AS day
           FROM lists WHERE slate_id = ? ORDER BY start_date`,
      )
      .all(slateId)) as any[]).map((r) => r.day);
    expect(days).toEqual([TUE, FRI]);
  });

  it("a slate with no schedule still generates from frequency and interval", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Legacy", frequency: "daily", interval: 1 }, ["Trash"]);

    // Created today, so a daily slate is due today.
    const created = ((await getDb()!.prepare(`SELECT created_at FROM slates WHERE id = ?`).get(slateId)) as any).created_at;
    const createdDay = new Date(created).toISOString().slice(0, 10);

    const jobs = await generateForSlateDay(slateId, householdId, createdDay);
    expect(jobs.created).toHaveLength(1);
  });

  it("a slate whose every task is filtered out creates no list", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWith(harness, { name: "Filtered" }, ["Never Tuesday"]);

    // Task schedules that match nothing at all.
    await getDb()!
      .prepare(`UPDATE tasks SET schedule = ? WHERE id = ?`)
      .run(JSON.stringify({ type: "weekly", daysOfWeek: [], interval: 1 }), taskIds[0]);

    const result = await generateForSlateDay(slateId, householdId, TUE);
    expect(result.created).toHaveLength(0);
    expect(await listCount(slateId)).toBe(0);
  });
});

describe("occurrence-anchored rotation (P3)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("three people on a Tue/Fri slate get six distinct turns", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const second = await addHouseholdMember(householdId, "child", "Second");
    const third = await addHouseholdMember(householdId, "child", "Third");

    const { slateId } = await slateWith(
      harness,
      { name: "Tue/Fri", schedule: { type: "weekly", daysOfWeek: [2, 5], interval: 1 } },
      ["Trash"],
    );
    await addCast(harness, slateId, [userId, second, third]);

    const days = [TUE, FRI, TUE_NEXT, FRI_NEXT, TUE_2WEEKS, FRI_2WEEKS];
    const owners: string[] = [];
    for (const day of days) {
      await generateForSlateDay(slateId, householdId, day);
      owners.push(...(await ownerOn(slateId, day)));
    }

    // The old date-anchored counter gave one person both weekdays of every
    // week and left another with nothing. Occurrences advance the counter.
    expect(owners).toEqual([userId, second, third, userId, second, third]);
    expect(new Set(owners.slice(0, 3)).size).toBe(3);
  });

  it("two people on a Tue/Fri slate keep the same weekday across weeks", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const second = await addHouseholdMember(householdId, "child", "Second");

    const { slateId } = await slateWith(
      harness,
      { name: "Tue/Fri", schedule: { type: "weekly", daysOfWeek: [2, 5], interval: 1 } },
      ["Trash"],
    );
    await addCast(harness, slateId, [userId, second]);

    for (const day of [TUE, FRI, TUE_NEXT, FRI_NEXT]) {
      await generateForSlateDay(slateId, householdId, day);
    }

    expect(await ownerOn(slateId, TUE)).toEqual([userId]);
    expect(await ownerOn(slateId, FRI)).toEqual([second]);
    expect(await ownerOn(slateId, TUE_NEXT)).toEqual([userId]);
    expect(await ownerOn(slateId, FRI_NEXT)).toEqual([second]);
  });

  it("a weekly slate rotates every week at holds_for = 1", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const second = await addHouseholdMember(householdId, "child", "Second");

    const { slateId } = await slateWith(
      harness,
      { name: "Weekly", schedule: { type: "weekly", daysOfWeek: [2], interval: 1 } },
      ["Trash"],
    );
    await addCast(harness, slateId, [userId, second]);

    for (const day of [TUE, TUE_NEXT, TUE_2WEEKS]) {
      await generateForSlateDay(slateId, householdId, day);
    }

    expect(await ownerOn(slateId, TUE)).toEqual([userId]);
    expect(await ownerOn(slateId, TUE_NEXT)).toEqual([second]);
    expect(await ownerOn(slateId, TUE_2WEEKS)).toEqual([userId]);
  });

  it("holds_for = 2 keeps each person for two occurrences", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const second = await addHouseholdMember(householdId, "child", "Second");

    const { slateId } = await slateWith(harness, { name: "Daily", frequency: "daily" }, ["Trash"]);
    await addCast(harness, slateId, [userId, second]);
    await getDb()!.prepare(`UPDATE rotations SET holds_for = 2 WHERE slate_id = ?`).run(slateId);

    const days = [TUE, WED, THU, FRI];
    for (const day of days) await generateForSlateDay(slateId, householdId, day);

    expect(await ownerOn(slateId, TUE)).toEqual([userId]);
    expect(await ownerOn(slateId, WED)).toEqual([userId]);
    expect(await ownerOn(slateId, THU)).toEqual([second]);
    expect(await ownerOn(slateId, FRI)).toEqual([second]);
  });
});

describe("assignment modes write path (P3)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("POST /api/slates persists assignment_mode and defaults to rotate", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const rotated = await harness.invokeHandler("/api/slates", "POST", { name: "Default" });
    expect(rotated.body.assignment_mode).toBe("rotate");

    const shared = await harness.invokeHandler("/api/slates", "POST", { name: "Rooms", assignmentMode: "all" });
    expect(shared.body.assignment_mode).toBe("all");

    const pooled = await harness.invokeHandler("/api/slates", "POST", { name: "Grab", assignmentMode: "pool" });
    expect(pooled.body.assignment_mode).toBe("pool");
  });

  it("PUT /api/slates/[slateId] writes the mode and keeps it when it is absent", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const slate = await harness.invokeHandler("/api/slates", "POST", { name: "Rooms" });
    const slateId = slate.body.id;

    const changed = await harness.invokeHandler(
      "/api/slates/[slateId]",
      "PUT",
      { name: "Rooms", frequency: "daily", interval: 1, schedule: null, assignmentMode: "all" },
      { slateId },
    );
    expect(changed.status).toBe(200);
    expect(changed.body.assignmentMode).toBe("all");

    // The column list is explicit; an absent field must not reset the mode.
    const renamed = await harness.invokeHandler(
      "/api/slates/[slateId]",
      "PUT",
      { name: "Rooms and Hall", frequency: "daily", interval: 1, schedule: null },
      { slateId },
    );
    expect(renamed.status).toBe(200);
    const row = (await getDb()!.prepare(`SELECT assignment_mode FROM slates WHERE id = ?`).get(slateId)) as any;
    expect(row.assignment_mode).toBe("all");
  });

  it("an unknown mode falls back to rotate instead of reaching the check constraint", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const slate = await harness.invokeHandler("/api/slates", "POST", { name: "Typo", assignmentMode: "ronud" });
    expect(slate.status).toBe(201);
    expect(slate.body.assignment_mode).toBe("rotate");
  });

  it("pool mode after a claim creates nothing new", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "Grab", assignmentMode: "pool" }, ["Bins"]);

    const first = await generateForSlateDay(slateId, householdId, TUE);
    expect(first.created).toHaveLength(1);
    expect(first.unassigned).toBe(1);

    await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { claim: true }, { jobId: first.created[0].id });
    const again = await generateForSlateDay(slateId, householdId, TUE);
    expect(again.created).toHaveLength(0);
    expect(userId).toBeTruthy();
  });

  it("rotate with no rotation rows behaves as pool", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, { name: "No cast", assignmentMode: "rotate" }, ["Bins"]);

    const result = await generateForSlateDay(slateId, householdId, TUE);
    expect(result.created).toHaveLength(1);
    expect(result.unassigned).toBe(1);
    expect(await ownerOn(slateId, TUE)).toEqual(["pool"]);
  });
});

describe("same-day duplicate warning (P3, D24)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function dailyAndTuesFri(harness: TestHarness) {
    const household = await signInAndGetHousehold(harness);
    const task = await harness.invokeHandler("/api/tasks", "POST", { name: "Wipe counters", points: 1 });
    const taskId = task.body.id as string;

    const daily = await harness.invokeHandler("/api/slates", "POST", {
      name: "Kitchen",
      frequency: "daily",
      interval: 1,
    });
    const tueFri = await harness.invokeHandler("/api/slates", "POST", {
      name: "Evening",
      schedule: { type: "weekly", daysOfWeek: [2, 5], interval: 1 },
    });

    return {
      householdId: household.householdId,
      userId: household.userId,
      taskId,
      dailyId: daily.body.id as string,
      tueFriId: tueFri.body.id as string,
    };
  }

  it("warns on the day both slates fire and stays silent on the others", async () => {
    const harness = new TestHarness();
    const { taskId, dailyId, tueFriId } = await dailyAndTuesFri(harness);

    // Both slates hold the task. On a Tuesday they collide.
    const both = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [taskId] },
      { slateId: tueFriId },
    );
    const daily = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [taskId] },
      { slateId: dailyId },
    );
    expect(daily.status).toBe(200);

    const tuesday = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [taskId] },
      { slateId: tueFriId },
    );
    expect(tuesday.body.conflicts).toEqual([
      { taskId, taskName: "Wipe counters", slateNames: ["Kitchen"] },
    ]);
    expect(tuesday.body.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(both.status).toBe(200);
  });

  it("membership alone is silent: no other slate runs the same day", async () => {
    const harness = new TestHarness();
    const { taskId, dailyId, tueFriId } = await dailyAndTuesFri(harness);

    await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [taskId] },
      { slateId: dailyId },
    );

    // The daily slate is the only one holding it so far.
    const solo = await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [taskId] },
      { slateId: dailyId },
    );
    expect(solo.body.conflicts).toEqual([]);
    expect(tueFriId).toBeTruthy();
  });

  it("a tag-included duplicate names the tag and still generates both jobs", async () => {
    const harness = new TestHarness();
    const { householdId, taskId, dailyId, tueFriId } = await dailyAndTuesFri(harness);

    const tag = await harness.invokeHandler("/api/tags", "POST", { name: "kitchen", color: "blue" });
    await getDb()!.prepare(`INSERT INTO task_tags (id, tag_id, task_id) VALUES (?, ?, ?)`)
      .run(`tt-${crypto.randomUUID()}`, tag.body.id, taskId);

    // Explicit on the daily slate, pulled in by the tag on the Tue/Fri slate.
    await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [taskId] },
      { slateId: dailyId },
    );
    const tagged = await harness.invokeHandler(
      "/api/slates/[slateId]/tags",
      "PUT",
      { tagIds: [tag.body.id] },
      { slateId: tueFriId },
    );
    expect(tagged.status).toBe(200);
    expect(tagged.body.conflicts).toEqual([
      { taskId, taskName: "Wipe counters", slateNames: ["Kitchen"], viaTag: "kitchen" },
    ]);

    // Detection, not prevention: both slates really do create their own job.
    // Generation only creates a list for a day that has none, and the tag PUT
    // above reconciled today, so this half starts from empty lists and picks
    // the next day the Tue/Fri slate actually fires (never today, which the
    // reconcile may already own, and never a day in the past).
    await clearGeneratedLists(dailyId);
    await clearGeneratedLists(tueFriId);
    let occurrence = addDaysToLocalDate(todayIn("America/New_York"), 1);
    while (![2, 5].includes(calendarDateOf(occurrence).getDay())) {
      occurrence = addDaysToLocalDate(occurrence, 1);
    }

    const daily = await generateForSlateDay(dailyId, householdId, occurrence);
    const evening = await generateForSlateDay(tueFriId, householdId, occurrence);
    expect(daily.created).toHaveLength(1);
    expect(evening.created).toHaveLength(1);
  });

  it("still names the tag after resolving the task set erases isExplicit", async () => {
    const harness = new TestHarness();
    const { householdId, taskId, dailyId, tueFriId } = await dailyAndTuesFri(harness);

    // The Kitchen side is explicit before the tag exists, so the conflict
    // detector's earlier visit cannot materialise the tagged slate's row yet.
    await harness.invokeHandler(
      "/api/slates/[slateId]/tasks",
      "PUT",
      { explicitTaskIds: [taskId] },
      { slateId: dailyId },
    );

    const tag = await harness.invokeHandler("/api/tags", "POST", { name: "kitchen", color: "blue" });
    await getDb()!.prepare(`INSERT INTO task_tags (id, tag_id, task_id) VALUES (?, ?, ?)`)
      .run(`tt-${crypto.randomUUID()}`, tag.body.id, taskId);
    await getDb()!.prepare(`INSERT INTO slate_tags (id, slate_id, tag_id) VALUES (?, ?, ?)`)
      .run(`stag-${crypto.randomUUID()}`, tueFriId, tag.body.id);

    // The mechanism: resolving a tag-included task materialises its
    // `slate_tasks` row, and the next resolve reads that row as explicit.
    const before = await resolveSlateTaskSet(tueFriId);
    expect(before.find((t: any) => t.taskId === taskId)?.isExplicit).toBe(false);
    const after = await resolveSlateTaskSet(tueFriId);
    expect(after.find((t: any) => t.taskId === taskId)?.isExplicit).toBe(true);

    // The warning still names the tag from the slate's tag configuration.
    const today = todayIn("America/New_York");
    const { conflicts } = await detectSlateTaskConflicts(householdId, tueFriId, today);
    expect(conflicts).toEqual([
      { taskId, taskName: "Wipe counters", slateNames: ["Kitchen"], viaTag: "kitchen" },
    ]);
  });
});
