/**
 * Request-id forensics (observability P2, O15/O16).
 *
 * Integration through `resetDb()`. Rows are seeded with known request ids across
 * the five record tables and **two households**; the module runs as the table
 * owner (no tenant scope), so the cross-tenant rows must come back.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { lookupByRequestId, lookupByUser } from "@/lib/requestForensics";

const A = { household: "hh-a", householdName: "Household A" };
const B = { household: "hh-b", householdName: "Household B" };

async function seedBaseline(): Promise<void> {
  const db = getDb();

  await db
    .prepare(`INSERT INTO households (id, name, slug, timezone) VALUES (?, ?, ?, 'UTC')`)
    .run(A.household, A.householdName, A.household);
  await db
    .prepare(`INSERT INTO households (id, name, slug, timezone) VALUES (?, ?, ?, 'UTC')`)
    .run(B.household, B.householdName, B.household);

  const people = [
    ["u-a-parent", "Alice A", A.household, "parent"],
    ["u-a-child", "Amy A", A.household, "child"],
    ["u-b-parent", "Bob B", B.household, "parent"],
  ] as const;
  for (const [id, name, household, role] of people) {
    await db
      .prepare(`INSERT INTO users (id, email, name) VALUES (?, ?, ?)`)
      .run(id, `${id}@forensics.test`, name);
    await db
      .prepare(
        `INSERT INTO memberships (id, household_id, user_id, role, points_total)
         VALUES (?, ?, ?, ?, 0)`,
      )
      .run(`m-${id}`, household, id, role);
  }

  for (const [suffix, household] of [["a", A.household], ["b", B.household]] as const) {
    await db
      .prepare(
        `INSERT INTO lists (id, slate_id, household_id, name, start_date, period, status)
         VALUES (?, ?, ?, ?, ?, 'day', 'active')`,
      )
      .run(`list-${suffix}`, `slate-${suffix}`, household, `List ${suffix}`, "2026-01-01T00:00:00Z");
    await db
      .prepare(`INSERT INTO jobs (id, list_id, name, points, status) VALUES (?, ?, ?, ?, 'todo')`)
      .run(
        `job-${suffix}`,
        `list-${suffix}`,
        suffix === "a" ? "Wash dishes" : "Mow the lawn",
        5,
      );
  }
}

describe("lookupByRequestId", () => {
  beforeEach(async () => {
    await resetDb();
    await seedBaseline();
  });

  it("returns every table the request stamped, with names, across both households", async () => {
    const db = getDb();
    const requestId = "req-shared-1";

    await db
      .prepare(
        `INSERT INTO job_history (id, job_id, action, user_id, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("jh-1", "job-a", "completed", "u-a-parent", "2026-01-01T10:00:00Z", requestId);

    await db
      .prepare(
        `INSERT INTO points_ledger (id, household_id, user_id, job_id, kind, points, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("pl-1", B.household, "u-b-parent", "job-b", "work", 5, "2026-01-01T10:01:00Z", requestId);

    await db
      .prepare(
        `INSERT INTO reviews (id, job_id, household_id, reviewer_id, requested_by, status, kind, created_at, updated_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "rev-1",
        "job-a",
        A.household,
        "u-a-parent",
        "u-a-child",
        "approved",
        "completion",
        "2026-01-01T10:02:00Z",
        "2026-01-01T10:02:00Z",
        requestId,
      );

    await db
      .prepare(
        `INSERT INTO notification_events (id, household_id, type, payload, actor_user_id, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "nev-1",
        B.household,
        "job_auto_approved",
        JSON.stringify({}),
        "u-b-parent",
        "2026-01-01T10:03:00Z",
        requestId,
      );

    await db
      .prepare(
        `INSERT INTO notifications (id, event_id, household_id, recipient_user_id, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("ntf-1", "nev-1", B.household, "u-b-parent", "2026-01-01T10:04:00Z", requestId);

    const result = await lookupByRequestId(requestId);

    expect(result.requestId).toBe(requestId);
    expect(result.tick).toBeNull();

    expect(result.jobHistory).toHaveLength(1);
    expect(result.jobHistory[0]).toMatchObject({
      action: "completed",
      job: { id: "job-a", name: "Wash dishes" },
      user: { id: "u-a-parent", name: "Alice A" },
      household: { id: A.household, name: A.householdName },
    });

    expect(result.pointsLedger).toHaveLength(1);
    expect(result.pointsLedger[0]).toMatchObject({
      kind: "work",
      points: 5,
      user: { id: "u-b-parent", name: "Bob B" },
      job: { id: "job-b", name: "Mow the lawn" },
      household: { id: B.household, name: B.householdName },
    });

    expect(result.reviews).toHaveLength(1);
    expect(result.reviews[0]).toMatchObject({
      kind: "completion",
      status: "approved",
      reviewer: { id: "u-a-parent", name: "Alice A" },
      requestedBy: { id: "u-a-child", name: "Amy A" },
      job: { id: "job-a", name: "Wash dishes" },
    });

    expect(result.notificationEvents).toHaveLength(1);
    expect(result.notificationEvents[0]).toMatchObject({
      type: "job_auto_approved",
      actor: { id: "u-b-parent", name: "Bob B" },
      household: { id: B.household, name: B.householdName },
    });

    expect(result.notifications).toHaveLength(1);
    expect(result.notifications[0]).toMatchObject({
      eventType: "job_auto_approved",
      recipient: { id: "u-b-parent", name: "Bob B" },
      household: { id: B.household, name: B.householdName },
    });
  });

  it("resolves a tick:<runId> id to its scheduler_runs row", async () => {
    const runId = "run-11111111-1111-1111-1111-111111111111";
    await getDb()
      .prepare(
        `INSERT INTO scheduler_runs
           (id, started_at, finished_at, households_due, units_planned, units_done,
            units_failed, jobs_created, jobs_lost, jobs_auto_done, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runId,
        "2026-01-02T06:00:00Z",
        "2026-01-02T06:04:00Z",
        2,
        3,
        2,
        1,
        7,
        1,
        4,
        "one unit failed",
      );

    const result = await lookupByRequestId(`tick:${runId}`);

    expect(result.tick).toMatchObject({
      runId,
      householdsDue: 2,
      unitsPlanned: 3,
      unitsDone: 2,
      unitsFailed: 1,
      jobsCreated: 7,
      jobsLost: 1,
      jobsAutoDone: 4,
      error: "one unit failed",
    });
    expect(result.jobHistory).toEqual([]);
  });
});

describe("lookupByUser", () => {
  beforeEach(async () => {
    await resetDb();
    await seedBaseline();
  });

  it("returns the member's request ids newest-first, skipping null ids", async () => {
    const db = getDb();
    const at = (hour: number) => `2026-02-01T${String(hour).padStart(2, "0")}:00:00Z`;

    await db
      .prepare(
        `INSERT INTO job_history (id, job_id, action, user_id, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("jh-u1", "job-a", "completed", "u-a-parent", at(1), "req-h");
    await db
      .prepare(
        `INSERT INTO points_ledger (id, household_id, user_id, job_id, kind, points, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("pl-u1", A.household, "u-a-parent", "job-a", "work", 5, at(2), "req-pl");
    await db
      .prepare(
        `INSERT INTO reviews (id, job_id, household_id, reviewer_id, requested_by, status, kind, created_at, updated_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "rev-u1",
        "job-a",
        A.household,
        "u-a-parent",
        "u-a-child",
        "pending",
        "takeover",
        at(3),
        at(3),
        "req-rev",
      );
    await db
      .prepare(
        `INSERT INTO notification_events (id, household_id, type, payload, actor_user_id, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("nev-u1", A.household, "job_auto_approved", JSON.stringify({}), "u-a-parent", at(4), "req-nev");
    await db
      .prepare(
        `INSERT INTO notifications (id, event_id, household_id, recipient_user_id, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("ntf-u1", "nev-u1", A.household, "u-a-parent", at(5), "req-ntf");

    // Request-less rows must never surface as a `null` / empty request id.
    await db
      .prepare(
        `INSERT INTO job_history (id, job_id, action, user_id, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, NULL)`,
      )
      .run("jh-null", "job-a", "claimed", "u-a-parent", at(6));

    const result = await lookupByUser("u-a-parent");

    expect(result.userId).toBe("u-a-parent");
    expect(result.requests.map((row) => row.requestId)).toEqual([
      "req-ntf",
      "req-nev",
      "req-rev",
      "req-pl",
      "req-h",
    ]);
    expect(result.requests.every((row) => row.requestId)).toBe(true);
    expect(result.requests.map((row) => row.table)).toEqual([
      "notifications",
      "notification_events",
      "reviews",
      "points_ledger",
      "job_history",
    ]);
    expect(result.requests[0].summary).toBe("job_auto_approved");
    expect(result.requests[2].summary).toContain("takeover");
  });

  it("dedupes a request id that stamped several tables to one row", async () => {
    const db = getDb();
    const requestId = "req-multi";

    await db
      .prepare(
        `INSERT INTO job_history (id, job_id, action, user_id, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("jh-multi", "job-a", "completed", "u-a-parent", "2026-03-01T09:00:00Z", requestId);
    await db
      .prepare(
        `INSERT INTO points_ledger (id, household_id, user_id, job_id, kind, points, created_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("pl-multi", A.household, "u-a-parent", "job-a", "work", 5, "2026-03-01T09:01:00Z", requestId);

    const result = await lookupByUser("u-a-parent");
    expect(result.requests).toHaveLength(1);
    expect(result.requests[0].requestId).toBe(requestId);
    // Newest activity wins: the ledger row stamped a minute later.
    expect(result.requests[0].table).toBe("points_ledger");
  });
});
