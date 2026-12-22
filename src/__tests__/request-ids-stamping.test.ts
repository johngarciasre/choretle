/**
 * Observability P2: every record-table insert stamps the request id.
 *
 * Drives the real routes through `TestHarness`, passing `x-request-id` the way
 * middleware forwards it, and asserts the row carries it. Also covers the
 * explicit-override path and the tick's `tick:<runId>` scope.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { currentRequestId, runWithRequestId, runWithTenant } from "@/db/tenant";
import { TestHarness } from "./integration/harness";
import {
  addHouseholdMember,
  createListFixture,
  signInAndGetHousehold,
} from "./integration/fixtures";
import { publishNotification } from "@/lib/notifications/notify";
import { runTick } from "@/lib/tick";
import { startOfLocalDay, todayIn } from "@/lib/schedule";

function rid(): string {
  return crypto.randomUUID();
}

async function requestIds(table: string, where: string, params: any[]): Promise<string[]> {
  const rows = (await getDb()
    .prepare(`SELECT request_id FROM ${table} WHERE ${where}`)
    .all(...params)) as any[];
  return rows.map((row) => row.request_id);
}

async function createJob(
  harness: TestHarness,
  listId: string,
  assignedTo: string,
): Promise<string> {
  const res = await harness.invokeHandler("/api/jobs", "POST", {
    listId,
    name: "Chore",
    points: 5,
    assignedTo,
  });
  expect(res.status).toBe(200);
  return res.body.id as string;
}

describe("request-id stamping", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("stamps job_history and points_ledger from a completion route", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    const jobId = await createJob(harness, listId, userId);

    const requestId = rid();
    const done = await harness.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "done" },
      { jobId },
      { "x-request-id": requestId },
    );
    expect(done.status).toBe(200);

    expect(await requestIds("job_history", "job_id = ?", [jobId])).toEqual([requestId]);
    expect(
      await requestIds("points_ledger", "job_id = ? AND kind = 'work'", [jobId]),
    ).toEqual([requestId]);
  });

  it("stamps route-level job_history and reviews inserts", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    const jobId = await createJob(harness, listId, userId);

    const requestId = rid();
    const doing = await harness.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "doing" },
      { jobId },
      { "x-request-id": requestId },
    );
    expect(doing.status).toBe(200);
    const submitted = await harness.invokeHandler(
      "/api/jobs/[jobId]",
      "PUT",
      { status: "under_review" },
      { jobId },
      { "x-request-id": requestId },
    );
    expect(submitted.status).toBe(200);

    expect(
      await requestIds("job_history", "job_id = ? AND user_id = ?", [jobId, userId]),
    ).toEqual([requestId, requestId]);
    expect(await requestIds("reviews", "job_id = ?", [jobId])).toEqual([requestId]);
  });

  it("stamps a takeover review insert", async () => {
    const owner = new TestHarness();
    const { householdId, userId: ownerId } = await signInAndGetHousehold(owner);
    const listId = await createListFixture(householdId);
    const jobId = await createJob(owner, listId, ownerId);

    const otherId = await addHouseholdMember(householdId, "parent", "Other Parent");
    const otherRow = (await getDb()
      .prepare(`SELECT email FROM users WHERE id = ?`)
      .get(otherId)) as any;
    const requester = new TestHarness();
    const signIn = await requester.invokeHandler("/api/auth/signin", "POST", {
      email: otherRow.email,
      password: "test",
    });
    expect(signIn.status).toBe(200);

    const requestId = rid();
    const res = await requester.invokeHandler(
      "/api/jobs/[jobId]/takeover",
      "POST",
      undefined,
      { jobId },
      { "x-request-id": requestId },
    );
    expect(res.status).toBe(200);
    expect(await requestIds("reviews", "job_id = ? AND kind = 'takeover'", [jobId])).toEqual([
      requestId,
    ]);
  });

  it("stamps notification_events and notifications with an explicit requestId", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);

    const requestId = rid();
    const published = await publishNotification({
      householdId,
      type: "job_auto_approved",
      payload: { jobId: "job-1", jobName: "Chore", points: 5, reason: "stale" },
      audience: { kind: "user", userId },
      requestId,
    });
    expect(published.published).toBe(true);

    expect(await requestIds("notification_events", "household_id = ?", [householdId])).toEqual([
      requestId,
    ]);
    expect(await requestIds("notifications", "household_id = ?", [householdId])).toEqual([
      requestId,
    ]);
  });

  it("defaults to the active request scope, and an explicit id overrides it", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);

    const scoped = rid();
    await runWithTenant(
      householdId,
      () =>
        publishNotification({
          householdId,
          type: "job_auto_approved",
          payload: { jobId: "job-1", jobName: "Chore", points: 5, reason: "stale" },
          audience: { kind: "user", userId },
          dedupeKey: "scope",
        }),
      scoped,
    );
    expect(await requestIds("notification_events", "dedupe_key = 'scope'", [])).toEqual([scoped]);

    const explicit = rid();
    await runWithTenant(
      householdId,
      () =>
        publishNotification({
          householdId,
          type: "job_auto_approved",
          payload: { jobId: "job-2", jobName: "Chore", points: 5, reason: "stale" },
          audience: { kind: "user", userId },
          dedupeKey: "override",
          requestId: explicit,
        }),
      scoped,
    );
    expect(await requestIds("notification_events", "dedupe_key = 'override'", [])).toEqual([
      explicit,
    ]);
  });
});

describe("nested request-id scopes", () => {
  it("restores the outer request id after an inner runWithRequestId", async () => {
    await runWithRequestId("outer", async () => {
      expect(currentRequestId()).toBe("outer");
      await runWithRequestId("inner", async () => {
        expect(currentRequestId()).toBe("inner");
      });
      expect(currentRequestId()).toBe("outer");
    });
  });

  it("restores an outer request id when a nested runWithTenant overrides it", async () => {
    await runWithTenant(
      "household-h",
      async () => {
        expect(currentRequestId()).toBe("outer");
        // No new id: the outer one is inherited.
        await runWithTenant("household-h", async () => {
          expect(currentRequestId()).toBe("outer");
        });
        // A new id applies inside only, then the outer one is restored.
        await runWithTenant("household-h", async () => {
          expect(currentRequestId()).toBe("inner");
        }, "inner");
        expect(currentRequestId()).toBe("outer");
      },
      "outer",
    );
  });
});

describe("tick request id", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("stamps a forced manual tick with the request id, not tick:<runId>", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    const jobId = await createJob(harness, listId, userId);

    // Submitted work is auto-approved by `runHouseholdDay`'s retirement pass.
    await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });

    const requestId = rid();
    const res = await harness.invokeHandler(
      "/api/schedules/tick",
      "POST",
      undefined,
      undefined,
      { "x-request-id": requestId },
    );
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    // The manual tick runs under `withTenant`, not `runTick`, so there is no run
    // record to join — and the rows must carry the caller's request id.
    const runCount = (await getDb()
      .prepare(`SELECT count(*)::int AS n FROM scheduler_runs`)
      .get()) as any;
    expect(runCount.n).toBe(0);

    for (const table of ["job_history", "points_ledger", "notifications"]) {
      const ids = await requestIds(table, "request_id IS NOT NULL", []);
      expect(ids.length, table).toBeGreaterThan(0);
      expect(new Set(ids), table).toEqual(new Set([requestId]));
      expect(ids.some((id) => id.startsWith("tick:")), table).toBe(false);
    }
  });

  it("stamps every row the tick writes with tick:<runId>", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const listId = await createListFixture(householdId);
    const jobId = await createJob(harness, listId, userId);

    // Submitted work is auto-approved by retirement, which pays and notifies.
    await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "doing" }, { jobId });
    await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "under_review" }, { jobId });

    const day = todayIn("America/New_York");
    const at = new Date(startOfLocalDay(day, "America/New_York").getTime() + 12 * 60 * 60 * 1000);
    const result = await runTick(at);

    const run = await getDb()
      .prepare(`SELECT id FROM scheduler_runs WHERE id = ?`)
      .get(result.runId);
    expect(run).toBeTruthy();

    const tickId = `tick:${result.runId}`;
    for (const table of ["job_history", "points_ledger", "notification_events", "notifications"]) {
      const ids = await requestIds(table, "request_id IS NOT NULL", []);
      expect(ids.length, table).toBeGreaterThan(0);
      expect(new Set(ids), table).toEqual(new Set([tickId]));
    }
    // The tick creates no review rows; any seeded review keeps its own (null) id.
    expect(await requestIds("reviews", "request_id IS NOT NULL", [])).toEqual([]);
  });
});
