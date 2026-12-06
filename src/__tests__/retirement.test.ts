/**
 * P4 of the generation plan: retirement, `lost`, auto-approval, and what each
 * existing surface does with expired work.
 *
 * Day keys are strings throughout (`YYYY-MM-DD`), so "generate Tuesday" and
 * "generate Friday" mean exactly that whatever the machine's clock says.
 *
 * The week is derived from the clock, not hardcoded: `shouldGenerateList` floors
 * a day at the slate's `created_at`, and a literal week goes red once real time
 * moves past it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb, getDb } from "@/db";
import {
  signInAndGetHousehold,
  clearGeneratedLists,
  addHouseholdMember,
} from "./integration/fixtures";
import { generateForSlateDay } from "@/lib/slateAutoGen";
import { markLostJobs, retireJob } from "@/lib/retirement";
import { applyReview } from "@/lib/review";
import { runHouseholdDay } from "@/lib/tick";
import { addDaysToLocalDate, calendarDateOf, startOfLocalDay, todayIn } from "@/lib/schedule";

/** The fixture household is America/New_York; anchor on its next Tuesday. */
function nextTuesday(): string {
  let day = addDaysToLocalDate(todayIn("America/New_York"), 2);
  while (calendarDateOf(day).getDay() !== 2) {
    day = addDaysToLocalDate(day, 1);
  }
  return day;
}

const TUE = nextTuesday();
const WED = addDaysToLocalDate(TUE, 1);
const THU = addDaysToLocalDate(TUE, 2);
const FRI = addDaysToLocalDate(TUE, 3);
const SAT = addDaysToLocalDate(TUE, 4);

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
  points = 2,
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
    const task = await harness.invokeHandler("/api/tasks", "POST", { name, points });
    expect(task.status).toBe(200);
    taskIds.push(task.body.id);
  }
  const put = await harness.invokeHandler(
    "/api/slates/[slateId]/tasks",
    "PUT",
    { explicitTaskIds: taskIds },
    { slateId: slate.body.id },
  );
  expect(put.status).toBe(200);

  // P6: the tasks PUT reconciles today's list. Retirement is about the days this
  // file names explicitly, so the slate starts with no list at all.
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
  // P6: casting the slate reconciles today's list. These cases name their own
  // days, so forget the list the edit created and let the test create its own.
  await clearGeneratedLists(slateId);
}

async function jobByName(listId: string, name: string): Promise<any> {
  return await getDb()
    .prepare(`SELECT * FROM jobs WHERE list_id = ? AND name = ?`)
    .get(listId, name);
}

async function jobRow(jobId: string): Promise<any> {
  return await getDb().prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
}

async function historyFor(jobId: string): Promise<any[]> {
  return (await getDb()
    .prepare(`SELECT action, details, user_id FROM job_history WHERE job_id = ? ORDER BY created_at`)
    .all(jobId)) as any[];
}

async function pointsOf(userId: string): Promise<number> {
  const row = (await getDb()
    .prepare(`SELECT points_total FROM memberships WHERE user_id = ?`)
    .get(userId)) as any;
  return row?.points_total ?? 0;
}

/** One-off chores are timed in UTC here so the day boundary is not a variable. */
async function useUtcHousehold(householdId: string) {
  await getDb().prepare(`UPDATE households SET timezone = 'UTC' WHERE id = ?`).run(householdId);
}

describe("retirement: repeating work (D4)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("loses the previous list's open jobs when the next list is generated, and never touches done ones", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Trash", "Dishes"]);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    expect(dayOne.created).toHaveLength(2);
    const listOne = dayOne.created[0].listId;

    const trash = await jobByName(listOne, "Trash");
    const dishes = await jobByName(listOne, "Dishes");

    const done = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId: trash.id });
    expect(done.status).toBe(200);

    // Day two's list exists before retirement runs — that ordering is the rule:
    // a slate's earlier lists are retired by its next generation.
    await generateForSlateDay(slateId, householdId, WED);
    const result = await markLostJobs(householdId, WED);

    expect(result).toEqual({ lost: 1, autoApproved: 0 });

    const lostRow = await jobRow(dishes.id);
    expect(lostRow.status).toBe("lost");
    expect(lostRow.completed_at).toBeNull();

    const untouched = await jobRow(trash.id);
    expect(untouched.status).toBe("done");
    expect(untouched.completed_at).toBeTruthy();
    expect((await historyFor(trash.id)).filter((row) => row.action === "lost")).toHaveLength(0);

    // The completed chore paid 2; the lost chore added its worker penalty
    // (ceil(2 × 25%) = 1) as a negative row.
    expect(await pointsOf(userId)).toBe(1);
  });

  it("writes a job_history row with the reason, so 'where did my chore go' is answerable", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Dishes"]);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    await generateForSlateDay(slateId, householdId, WED);
    await markLostJobs(householdId, WED);

    const history = await historyFor(dayOne.created[0].id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ action: "lost", details: "superseded", user_id: null });
  });

  it("is idempotent: a second run for the same day changes nothing", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Dishes"]);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    await generateForSlateDay(slateId, householdId, WED);

    expect(await markLostJobs(householdId, WED)).toEqual({ lost: 1, autoApproved: 0 });
    expect(await markLostJobs(householdId, WED)).toEqual({ lost: 0, autoApproved: 0 });
    expect(await historyFor(dayOne.created[0].id)).toHaveLength(1);
  });

  it("does nothing while the next occurrence has not happened: a Tue/Fri chore is lost on Friday", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(
      harness,
      { schedule: { type: "weekly", daysOfWeek: [2, 5], interval: 1 } },
      ["Trash"],
    );
    await addCast(harness, slateId, [userId]);

    const tuesday = await generateForSlateDay(slateId, householdId, TUE);
    expect(tuesday.created).toHaveLength(1);
    const jobId = tuesday.created[0].id;

    // Wednesday and Thursday are not occurrences: no successor list, so the
    // Tuesday chore is still live. The window is the gap to the next
    // occurrence, never a fixed week.
    expect((await generateForSlateDay(slateId, householdId, WED)).created).toHaveLength(0);
    expect(await markLostJobs(householdId, WED)).toEqual({ lost: 0, autoApproved: 0 });
    expect(await markLostJobs(householdId, THU)).toEqual({ lost: 0, autoApproved: 0 });
    expect((await jobRow(jobId)).status).toBe("todo");

    const friday = await generateForSlateDay(slateId, householdId, FRI);
    expect(friday.created).toHaveLength(1);
    expect(await markLostJobs(householdId, FRI)).toEqual({ lost: 1, autoApproved: 0 });
    expect((await jobRow(jobId)).status).toBe("lost");
  });
});

describe("retirement: lists close when their replacement is created (D14)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("closes the predecessor list in the same transaction that creates the successor", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Dishes"]);
    await addCast(harness, slateId, [userId]);

    await generateForSlateDay(slateId, householdId, TUE);
    const lists = async () =>
      (await getDb()
        .prepare(`SELECT status, start_date FROM lists WHERE slate_id = ? ORDER BY start_date`)
        .all(slateId)) as any[];

    expect((await lists()).map((l) => l.status)).toEqual(["active"]);

    await generateForSlateDay(slateId, householdId, WED);
    expect((await lists()).map((l) => l.status)).toEqual(["closed", "active"]);

    await generateForSlateDay(slateId, householdId, THU);
    expect((await lists()).map((l) => l.status)).toEqual(["closed", "closed", "active"]);
  });
});

describe("retirement: one-off work (D5)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("expires a one-off chore three days past its due date, measured from the start of the household's day", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);

    const created = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Take out the trash",
      dueDate: `${TUE}T00:00:00.000Z`,
    });
    expect(created.status).toBe(200);
    const jobId = created.body.id;

    // Due Tuesday: Wednesday is a day later and Thursday two. Not stale yet.
    expect((await markLostJobs(householdId, WED)).lost).toBe(0);
    expect((await markLostJobs(householdId, THU)).lost).toBe(0);
    expect((await jobRow(jobId)).status).toBe("todo");

    // D5: three days after a Tuesday due date is Friday, so the chore is gone
    // on Friday — not Saturday. §13 states the same boundary ("lost on day 4,
    // not day 3"), which is why the comparison is inclusive.
    expect((await markLostJobs(householdId, FRI)).lost).toBe(1);
    expect((await jobRow(jobId)).status).toBe("lost");
    expect((await historyFor(jobId))[0]).toMatchObject({ action: "lost", details: "stale" });
  });

  it("uses created_at when the one-off chore has no due date", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);

    const created = await harness.invokeHandler("/api/jobs", "POST", { name: "Wipe the sill" });
    expect(created.status).toBe(200);
    const jobId = created.body.id;
    // The created_at is pinned into the derived week: THU is two days later and
    // SAT four, so only the latter is past the three-day grace window.
    await getDb().prepare(`UPDATE jobs SET created_at = ? WHERE id = ?`).run(`${TUE}T09:00:00.000Z`, jobId);

    expect((await markLostJobs(householdId, THU)).lost).toBe(0);
    expect((await markLostJobs(householdId, SAT)).lost).toBe(1);
  });
});

describe("retirement: a slate that is gone (D4)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("retires the open work of a deactivated slate and closes its lists", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Dishes"]);
    await addCast(harness, slateId, [userId]);

    const day = await generateForSlateDay(slateId, householdId, TUE);
    await getDb().prepare(`UPDATE slates SET is_active = 0 WHERE id = ?`).run(slateId);

    await getDb()
      .prepare(`UPDATE memberships SET points_total = 11 WHERE user_id = ? AND household_id = ?`)
      .run(userId, householdId);
    expect((await markLostJobs(householdId, WED))).toEqual({ lost: 1, autoApproved: 0 });

    const job = await jobRow(day.created[0].id);
    expect(job.status).toBe("lost");
    expect((await historyFor(job.id))[0]).toMatchObject({ action: "lost", details: "slate_inactive" });
    // `slate_inactive` is administrative: the assignee neither gains nor loses,
    // and a reset-to-zero would fail this nonzero assertion.
    expect(await pointsOf(userId)).toBe(11);

    const list = (await getDb().prepare(`SELECT status FROM lists WHERE id = ?`).get(day.created[0].listId)) as any;
    expect(list.status).toBe("closed");
  });

  it("retires the open work of a deleted slate, whose rows are simply gone", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Dishes"]);
    await addCast(harness, slateId, [userId]);

    const day = await generateForSlateDay(slateId, householdId, TUE);
    const removed = await harness.invokeHandler("/api/slates/[slateId]", "DELETE", undefined, { slateId });
    expect(removed.status).toBe(200);

    expect((await markLostJobs(householdId, WED)).lost).toBe(1);
    expect((await historyFor(day.created[0].id))[0]).toMatchObject({ details: "slate_inactive" });
  });
});

describe("retirement: under_review is auto-approved, never lost (D11)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("auto-approves at the next occurrence, keeps the points, and pays exactly once across two runs", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Wash car"], 5);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    const jobId = dayOne.created[0].id;

    for (const status of ["doing", "under_review"]) {
      const moved = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status }, { jobId });
      expect(moved.status).toBe(200);
    }

    await generateForSlateDay(slateId, householdId, WED);

    const first = await markLostJobs(householdId, WED);
    expect(first).toEqual({ lost: 0, autoApproved: 1 });

    const job = await jobRow(jobId);
    expect(job.status).toBe("done");
    expect(job.completed_at).toBeTruthy();
    expect(await pointsOf(userId)).toBe(5);

    // The same run again: completeJob's guard means nothing is paid twice.
    expect(await markLostJobs(householdId, WED)).toEqual({ lost: 0, autoApproved: 0 });
    expect(await pointsOf(userId)).toBe(5);

    const approvals = (await historyFor(jobId)).filter((row) => row.action === "auto_approved");
    expect(approvals).toHaveLength(1);
    expect(approvals[0].details).toContain("superseded");
  });

  it("auto-approves a submitted one-off chore when its window closes", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);

    const created = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Fix the gate",
      points: 3,
      assignedTo: userId,
      dueDate: `${TUE}T00:00:00.000Z`,
    });
    expect(created.status).toBe(200);
    const jobId = created.body.id;
    await getDb().prepare(`UPDATE jobs SET status = 'under_review' WHERE id = ?`).run(jobId);

    expect((await markLostJobs(householdId, SAT)).autoApproved).toBe(1);
    const job = await jobRow(jobId);
    expect(job.status).toBe("done");
    expect(await pointsOf(userId)).toBe(3);
    expect((await historyFor(jobId)).at(-1)).toMatchObject({ action: "auto_approved" });
  });
});

describe("retirement honours a pending takeover (P4)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  /** A pending takeover row, as `POST .../takeover` would write one. */
  async function addPendingTakeover(
    householdId: string,
    jobId: string,
    assignee: string,
    expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  ): Promise<string> {
    const id = `rev-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await getDb()
      .prepare(
        `INSERT INTO reviews (id, job_id, household_id, kind, requested_by, from_assignee, to_assignee, expires_at, status, created_at, updated_at)
         VALUES (?, ?, ?, 'takeover', ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(id, jobId, householdId, assignee, assignee, assignee, expiresAt, now, now);
    return id;
  }

  async function reviewById(reviewId: string): Promise<any> {
    return await getDb().prepare(`SELECT * FROM reviews WHERE id = ?`).get(reviewId);
  }

  it("does not lose a todo job whose owner has asked to hand it over", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Dishes"]);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    const jobId = dayOne.created[0].id;
    await generateForSlateDay(slateId, householdId, WED);
    await addPendingTakeover(householdId, jobId, userId);

    // A live request freezes the `lost` path. Without the guard this is
    // `{ lost: 1 }`: the job is superseded and would be retired.
    expect(await markLostJobs(householdId, WED)).toEqual({ lost: 0, autoApproved: 0 });
    const job = await jobRow(jobId);
    expect(job.status).toBe("todo");
    expect((await historyFor(jobId)).filter((row) => row.action === "lost")).toHaveLength(0);
  });

  it("still auto-approves under_review work with a pending takeover, and O7 cancels the request", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Wash car"], 5);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    const jobId = dayOne.created[0].id;
    for (const status of ["doing", "under_review"]) {
      const moved = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status }, { jobId });
      expect(moved.status).toBe(200);
    }
    const takeoverId = await addPendingTakeover(householdId, jobId, userId);

    await generateForSlateDay(slateId, householdId, WED);

    // The guard is on the `lost` path only: submitted work still reaches
    // `completeJob`, which resolves the takeover through O7 (D11/O6).
    expect(await markLostJobs(householdId, WED)).toEqual({ lost: 0, autoApproved: 1 });
    expect((await jobRow(jobId)).status).toBe("done");
    expect(await pointsOf(userId)).toBe(5);

    const takeover = await reviewById(takeoverId);
    expect(takeover.status).toBe("cancelled");
    expect(takeover.decision_source).toBeNull();
    expect(takeover.decision_role).toBe("system");
  });

  it("does not lose a stale one-off job whose owner has asked to hand it over", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);

    const created = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Take out the trash",
      points: 3,
      assignedTo: userId,
      dueDate: `${TUE}T00:00:00.000Z`,
    });
    expect(created.status).toBe(200);
    const jobId = created.body.id;
    await addPendingTakeover(householdId, jobId, userId);

    // Due Tuesday, stale from Friday (D5). The one-off query has its own guard,
    // so a request on one-off work freezes it exactly as it freezes a slate job.
    expect(await markLostJobs(householdId, FRI)).toEqual({ lost: 0, autoApproved: 0 });
    expect((await jobRow(jobId)).status).toBe("todo");
    expect((await historyFor(jobId)).filter((row) => row.action === "lost")).toHaveLength(0);
  });

  it("auto-approves a submitted one-off chore with a pending takeover, and O7 cancels it", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    await useUtcHousehold(householdId);

    const created = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Fix the gate",
      points: 3,
      assignedTo: userId,
      dueDate: `${TUE}T00:00:00.000Z`,
    });
    expect(created.status).toBe(200);
    const jobId = created.body.id;
    for (const status of ["doing", "under_review"]) {
      const moved = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status }, { jobId });
      expect(moved.status).toBe(200);
    }
    const takeoverId = await addPendingTakeover(householdId, jobId, userId);

    // The one-off query's carve-out must let submitted work reach `completeJob`
    // (D11) even while a takeover is pending; O7 then resolves the request.
    expect(await markLostJobs(householdId, FRI)).toEqual({ lost: 0, autoApproved: 1 });
    expect((await jobRow(jobId)).status).toBe("done");
    expect(await pointsOf(userId)).toBe(3);
    expect((await reviewById(takeoverId)).status).toBe("cancelled");
  });

  it("re-asserts the freeze inside retireJob, not only in the candidate query", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Dishes"]);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    const jobId = dayOne.created[0].id;
    const takeoverId = await addPendingTakeover(householdId, jobId, userId);

    // Called directly, as reconcile's `REMOVED_FROM_SLATE` path calls it: the
    // guard lives in the UPDATE, so no caller can retire a frozen job.
    expect(await retireJob(getDb(), jobId, "superseded")).toBe(false);
    expect((await jobRow(jobId)).status).toBe("todo");
    expect((await historyFor(jobId)).filter((row) => row.action === "lost")).toHaveLength(0);

    // Once the request is decided the job is retirable again.
    await applyReview(takeoverId, "cancelled", { actorId: null, source: "system" });
    expect(await retireJob(getDb(), jobId, "superseded")).toBe(true);
    expect((await jobRow(jobId)).status).toBe("lost");
  });
});

describe("lost work is unreachable through the job API", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("refuses a status change and a claim on a lost job", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Dishes"]);
    // Pool mode: the job is unassigned, so a refused claim can only be the
    // status guard. Without it, `assigned_to IS NULL` alone would let the job
    // be grabbed back out of `lost`.
    await getDb().prepare(`UPDATE slates SET assignment_mode = 'pool' WHERE id = ?`).run(slateId);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    await generateForSlateDay(slateId, householdId, WED);
    await markLostJobs(householdId, WED);
    const jobId = dayOne.created[0].id;
    const lostRow = await jobRow(jobId);
    expect(lostRow.status).toBe("lost");
    expect(lostRow.assigned_to).toBeNull();

    const statusChange = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    expect(statusChange.status).toBe(400);

    const claim = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { claim: true }, { jobId });
    expect(claim.status).toBe(409);

    const closing = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });
    expect(closing.status).toBe(400);

    // Nothing moved and nothing paid out.
    expect((await jobRow(jobId)).status).toBe("lost");
    expect(await pointsOf(userId)).toBe(0);
  });
});

describe("lost awareness on the existing surfaces", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("keeps lost work off the kanban board", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Dishes"]);
    await addCast(harness, slateId, [userId]);

    await generateForSlateDay(slateId, householdId, TUE);
    await generateForSlateDay(slateId, householdId, WED);
    await markLostJobs(householdId, WED);

    const kanban = await harness.invokeHandler("/api/jobs/kanban", "GET");
    expect(kanban.status).toBe(200);
    expect(kanban.body.jobs.map((j: any) => j.status)).toEqual(["todo"]);
  });

  it("keeps lost work out of the dashboard's list percentage", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Dishes", "Trash"]);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    const dayTwo = await generateForSlateDay(slateId, householdId, WED);

    // Today's list: one done, one lost (reconcile is what retires work from a
    // live list in P6; here the row is set directly so the denominator is the
    // only thing under test).
    const dishes = await jobByName(dayTwo.created[0].listId, "Dishes");
    const trash = await jobByName(dayTwo.created[0].listId, "Trash");
    expect(dayOne.created).toHaveLength(2);
    await getDb().prepare(`UPDATE jobs SET status = 'done' WHERE id = ?`).run(dishes.id);
    await getDb().prepare(`UPDATE jobs SET status = 'lost' WHERE id = ?`).run(trash.id);

    const dashboard = await harness.invokeHandler("/api/dashboard", "GET");
    expect(dashboard.status).toBe(200);
    const list = dashboard.body.parent.activeLists[0];
    expect(list.done_count).toBe(1);
    expect(list.lost_count).toBe(1);
    // 1 of 1 live job, not 1 of 2: lost work must not hold the percentage down.
    expect(list.total_jobs).toBe(1);
    expect(Math.round((list.done_count / list.total_jobs) * 100)).toBe(100);
  });

  it("reports lost work in its own column instead of counting it as incomplete", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId, taskIds } = await slateWith(harness, {}, ["Dishes"]);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    const dayTwo = await generateForSlateDay(slateId, householdId, WED);
    const closed = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId: dayTwo.created[0].id });
    expect(closed.status).toBe(200);
    await markLostJobs(householdId, WED);

    const perTask = await harness.invokeHandler("/api/reports?type=task", "GET");
    const taskStat = perTask.body.stats.find((s: any) => s.taskId === taskIds[0]);
    expect(taskStat).toMatchObject({ total: 2, done: 1, lost: 1 });

    const perMember = await harness.invokeHandler("/api/reports?type=member", "GET");
    const memberStat = perMember.body.stats.find((s: any) => s.userId === userId);
    expect(memberStat).toMatchObject({ totalJobs: 2, doneJobs: 1, lostJobs: 1 });

    const range = await harness.invokeHandler(
      `/api/reports?type=task_completion&startDate=${TUE}&endDate=${WED}`,
      "GET",
    );
    expect(range.status).toBe(200);
    const rangeStat = range.body.stats.find((s: any) => s.taskId === taskIds[0]);
    expect(rangeStat).toMatchObject({ totalJobs: 2, completedJobs: 1, lostJobs: 1 });
    // One live job, and it was done: 100%, not 50%.
    expect(rangeStat.completionRate).toBe(100);

    expect((await jobRow(dayOne.created[0].id)).status).toBe("lost");
  });
});

describe("retirement publishes the auto-approval notification (P1)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  /** Noon of `localDate` in the fixture household's zone, far from a boundary. */
  function noonOn(localDate: string, timezone = "America/New_York"): Date {
    return new Date(startOfLocalDay(localDate, timezone).getTime() + 12 * 60 * 60 * 1000);
  }

  async function notificationsFor(householdId: string): Promise<any[]> {
    return (await getDb()
      .prepare(`SELECT * FROM notifications WHERE household_id = ? ORDER BY created_at`)
      .all(householdId)) as any[];
  }

  async function eventsFor(householdId: string): Promise<any[]> {
    return (await getDb()
      .prepare(`SELECT * FROM notification_events WHERE household_id = ? ORDER BY created_at`)
      .all(householdId)) as any[];
  }

  function payloadOf(event: any): Record<string, unknown> {
    return typeof event.payload === "string" ? JSON.parse(event.payload) : event.payload;
  }

  /** Generate TUE, submit its only job for review, then generate WED (supersedes it). */
  async function submittedJobSupersededByWED(harness: TestHarness, points = 5) {
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Wash car"], points);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    const jobId = dayOne.created[0].id;
    for (const status of ["doing", "under_review"]) {
      const moved = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status }, { jobId });
      expect(moved.status).toBe(200);
    }

    await generateForSlateDay(slateId, householdId, WED);
    return { householdId, userId, jobId };
  }

  it("publishes exactly one unread notification for the worker and none for anyone else", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    // A second member makes "none for anyone else" an assertion, not an assumption.
    const otherId = await addHouseholdMember(householdId, "child", "Other");
    const { slateId } = await slateWith(harness, {}, ["Wash car"], 5);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    const jobId = dayOne.created[0].id;
    for (const status of ["doing", "under_review"]) {
      const moved = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status }, { jobId });
      expect(moved.status).toBe(200);
    }
    await generateForSlateDay(slateId, householdId, WED);

    expect(await markLostJobs(householdId, WED)).toEqual({ lost: 0, autoApproved: 1 });

    const rows = await notificationsFor(householdId);
    expect(rows).toHaveLength(1);
    const note = rows[0];
    expect(note.recipient_user_id).toBe(userId);
    expect(note.household_id).toBe(householdId);
    expect(note.read_at).toBeNull();
    expect(rows.some((row) => row.recipient_user_id === otherId)).toBe(false);

    const events = await eventsFor(householdId);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("job_auto_approved");
    const payload = payloadOf(events[0]);
    expect(payload.jobId).toBe(jobId);
    expect(payload.reason).toBe("superseded");
  });

  it("does not duplicate the notification when the tick re-runs the same day", async () => {
    const harness = new TestHarness();
    const { householdId, userId, jobId } = await submittedJobSupersededByWED(harness);

    const first = await runHouseholdDay(householdId, WED, noonOn(WED));
    expect(first.jobsAutoDone).toBe(1);
    const second = await runHouseholdDay(householdId, WED, noonOn(WED));
    expect(second.jobsAutoDone).toBe(0);

    const rows = await notificationsFor(householdId);
    expect(rows).toHaveLength(1);
    expect(rows[0].recipient_user_id).toBe(userId);

    const events = await eventsFor(householdId);
    expect(events).toHaveLength(1);
    expect(payloadOf(events[0]).jobId).toBe(jobId);
  });

  it("publishes nothing when the completion is not the first one (firstCompletion: false)", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const { slateId } = await slateWith(harness, {}, ["Wash car"], 5);
    await addCast(harness, slateId, [userId]);

    const dayOne = await generateForSlateDay(slateId, householdId, TUE);
    const jobId = dayOne.created[0].id;
    for (const status of ["doing", "under_review"]) {
      const moved = await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status }, { jobId });
      expect(moved.status).toBe(200);
    }
    // Already completed once: `completeJob` reports firstCompletion: false even
    // though the row is still `under_review` and the transition succeeds.
    await getDb()
      .prepare(`UPDATE jobs SET completed_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), jobId);
    await generateForSlateDay(slateId, householdId, WED);

    expect((await markLostJobs(householdId, WED)).autoApproved).toBe(0);
    expect(await notificationsFor(householdId)).toHaveLength(0);
    expect(await eventsFor(householdId)).toHaveLength(0);
  });

  it("still completes and commits when the notification write fails (N4)", async () => {
    const harness = new TestHarness();
    const { householdId, jobId } = await submittedJobSupersededByWED(harness);

    // Fail only the publisher's event insert; every other statement (retirement,
    // completion, points, history) runs normally. The publisher catches the
    // throw and returns an error, so `markLostJobs` must resolve as usual.
    const db = getDb();
    const original = db.prepare.bind(db);
    const spy = vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      if (sql.includes("INSERT INTO notification_events")) throw new Error("notify down");
      return original(sql);
    }) as any);

    try {
      expect(await markLostJobs(householdId, WED)).toEqual({ lost: 0, autoApproved: 1 });
      expect((await jobRow(jobId)).status).toBe("done");
      expect(await notificationsFor(householdId)).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });
});
