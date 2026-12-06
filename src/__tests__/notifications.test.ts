/**
 * P0 of the notifications plan: the publisher against a real database.
 *
 * Seeded directly (no routes); `resetDb()` between cases. These pin the fanout
 * per audience kind, dedupe/idempotency, the never-throws contract, zero
 * recipients, validation drops, and household RLS isolation — scoped and not.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, resetDb } from "@/db";
import { runWithTenant } from "@/db/tenant";
import { publishNotification } from "@/lib/notifications/notify";
import type { Audience, PublishInput } from "@/lib/notifications/types";

interface Member {
  id: string;
  role: "parent" | "child" | "helper";
}

async function seedHousehold(householdId: string, members: Member[]): Promise<void> {
  const db = getDb();
  await db
    .prepare(`INSERT INTO households (id, name, slug) VALUES (?, ?, ?)`)
    .run(householdId, householdId, householdId);
  for (const member of members) {
    await db
      .prepare(`INSERT INTO users (id, email, name) VALUES (?, ?, ?)`)
      .run(member.id, `${member.id}@notifications.test`, member.id);
    await db
      .prepare(
        `INSERT INTO memberships (id, household_id, user_id, role, points_total)
         VALUES (?, ?, ?, ?, 0)`,
      )
      .run(`m-${member.id}`, householdId, member.id, member.role);
  }
}

const PAYLOAD = {
  jobId: "job-1",
  jobName: "Wash the dishes",
  points: 5,
  reason: "stale" as const,
};

function publish(overrides: Partial<PublishInput> = {}): Promise<any> {
  return publishNotification({
    householdId: "hh-a",
    type: "job_auto_approved",
    payload: PAYLOAD,
    audience: { kind: "household" },
    ...overrides,
  });
}

async function eventCount(): Promise<number> {
  const row = (await getDb().prepare(`SELECT count(*)::int AS n FROM notification_events`).get()) as any;
  return row.n;
}

async function notifications(): Promise<any[]> {
  return (await getDb()
    .prepare(`SELECT recipient_user_id, household_id FROM notifications ORDER BY recipient_user_id`)
    .all()) as any[];
}

async function recipients(): Promise<string[]> {
  return (await notifications()).map((row) => row.recipient_user_id);
}

const A_PARENTS = ["u-a-parent", "u-a-parent-2"];

beforeEach(async () => {
  await resetDb();
  await seedHousehold("hh-a", [
    { id: "u-a-parent", role: "parent" },
    { id: "u-a-parent-2", role: "parent" },
    { id: "u-a-child", role: "child" },
    { id: "u-a-helper", role: "helper" },
  ]);
  await seedHousehold("hh-b", [{ id: "u-b-parent", role: "parent" }]);
});

describe("publishNotification fanout", () => {
  it("resolves a user audience to exactly that person", async () => {
    const result = await publish({ audience: { kind: "user", userId: "u-a-child" } });

    expect(result).toMatchObject({ published: true, deduped: false, recipients: 1 });
    expect(result.error).toBeUndefined();
    expect(await recipients()).toEqual(["u-a-child"]);
    expect(await eventCount()).toBe(1);
  });

  it("resolves a role audience to current members with that role only", async () => {
    const result = await publish({ audience: { kind: "role", role: "parent" } });

    expect(result).toMatchObject({ published: true, recipients: A_PARENTS.length });
    expect(await recipients()).toEqual(A_PARENTS);
  });

  it("resolves a household audience to every member", async () => {
    const audience: Audience = { kind: "household" };
    const result = await publish({ audience });

    expect(result).toMatchObject({ published: true, recipients: 4 });
    expect(await recipients()).toEqual([
      "u-a-child",
      "u-a-helper",
      "u-a-parent",
      "u-a-parent-2",
    ]);
  });
});

describe("publishNotification dedupe (N7)", () => {
  it("publishes once for a repeated dedupe key and skips the second fanout", async () => {
    const first = await publish({ dedupeKey: "auto_approved:job-1" });
    const second = await publish({ dedupeKey: "auto_approved:job-1" });

    expect(first).toMatchObject({ published: true, deduped: false, recipients: 4 });
    expect(second).toMatchObject({ published: false, deduped: true, recipients: 0 });
    expect(await eventCount()).toBe(1);
    expect(await recipients()).toHaveLength(4);
  });

  it("still publishes the same key in a different household", async () => {
    await publish({ dedupeKey: "same-key" });
    const other = await publish({ householdId: "hh-b", dedupeKey: "same-key" });

    expect(other).toMatchObject({ published: true, deduped: false, recipients: 1 });
    expect(await eventCount()).toBe(2);
  });

  it("treats an omitted dedupe key as not idempotent", async () => {
    await publish();
    await publish();

    expect(await eventCount()).toBe(2);
    expect(await recipients()).toHaveLength(8);
  });
});

describe("publishNotification never throws (N4)", () => {
  it("resolves with an error when the database fails", async () => {
    const spy = vi.spyOn(getDb(), "prepare").mockImplementationOnce(() => {
      throw new Error("boom");
    });
    try {
      let result: any;
      await expect(
        (async () => {
          result = await publish();
        })(),
      ).resolves.toBeUndefined();
      expect(result).toMatchObject({ published: false, deduped: false, recipients: 0 });
      expect(result.error).toContain("boom");
      expect(await eventCount()).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("publishNotification zero recipients and validation", () => {
  it("records the event but no inbox rows when nobody matches", async () => {
    const result = await publish({
      householdId: "hh-b",
      audience: { kind: "role", role: "helper" },
    });

    expect(result).toMatchObject({ published: true, deduped: false, recipients: 0 });
    expect(result.error).toBeUndefined();
    expect(await eventCount()).toBe(1);
    expect(await recipients()).toEqual([]);
  });

  it("drops an unknown type without recording anything", async () => {
    const result = await publish({ type: "nope" as any });

    expect(result).toMatchObject({ published: false, deduped: false, recipients: 0 });
    expect(result.error).toBeTruthy();
    expect(await eventCount()).toBe(0);
  });

  it("drops a malformed payload without recording anything", async () => {
    const result = await publish({ payload: { jobId: "", jobName: "x", points: 1, reason: "stale" } });

    expect(result).toMatchObject({ published: false, deduped: false, recipients: 0 });
    expect(result.error).toBeTruthy();
    expect(await eventCount()).toBe(0);
  });
});

describe("publishNotification household isolation (RLS)", () => {
  it("keeps each household's events and inbox rows separate", async () => {
    await publish({ householdId: "hh-a" });
    await publish({ householdId: "hh-b" });

    const eventsA = (await runWithTenant("hh-a", () =>
      getDb().prepare(`SELECT household_id FROM notification_events ORDER BY household_id`).all(),
    )) as any[];
    const inboxA = (await runWithTenant("hh-a", () =>
      getDb().prepare(`SELECT household_id FROM notifications ORDER BY household_id`).all(),
    )) as any[];

    expect(eventsA).toEqual([{ household_id: "hh-a" }]);
    expect(inboxA).toHaveLength(4);
    expect(inboxA.every((row) => row.household_id === "hh-a")).toBe(true);
  });

  it("publishes successfully inside a matching tenant scope", async () => {
    // Under a tenant scope the event insert and the fanout's membership SELECT
    // both run as `choretle_app` under RLS, not as the owner.
    let result: any;
    await runWithTenant("hh-a", async () => {
      result = await publish({ audience: { kind: "role", role: "parent" } });
    });

    expect(result).toMatchObject({ published: true, deduped: false, recipients: 2 });
    expect(result.error).toBeUndefined();
    expect(await eventCount()).toBe(1);
    expect(await recipients()).toEqual(A_PARENTS);
  });

  it("returns an error, not a throw, when scoped to the wrong household", async () => {
    let result: any;
    await expect(
      runWithTenant("hh-a", async () => {
        result = await publish({ householdId: "hh-b" });
      }),
    ).resolves.toBeUndefined();

    expect(result).toMatchObject({ published: false, deduped: false, recipients: 0 });
    expect(result.error).toBeTruthy();
    expect(await eventCount()).toBe(0);
  });
});
