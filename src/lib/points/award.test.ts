/**
 * P1b: the award helper writes one ledger row and moves the cached total once.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb, withTx } from "@/db";
import { awardPoints } from "./award";

async function seedHousehold(id = "hh-award"): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO households (id, name, slug) VALUES (?, ?, ?)`)
    .run(id, id, id);
}

async function seedMember(userId = "u-award", pointsTotal = 0): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO users (id, email, name) VALUES (?, ?, ?)`)
    .run(userId, `${userId}@points.test`, userId);
  await getDb()!
    .prepare(
      `INSERT INTO memberships (id, household_id, user_id, role, points_total)
       VALUES (?, 'hh-award', ?, 'child', ?)`,
    )
    .run(`mem-${userId}`, userId, pointsTotal);
}

async function totalOf(userId = "u-award"): Promise<number> {
  const row = (await getDb()!
    .prepare(`SELECT points_total FROM memberships WHERE user_id = ?`)
    .get(userId)) as any;
  return row?.points_total ?? 0;
}

async function ledgerRows(): Promise<any[]> {
  return (await getDb()!.prepare(`SELECT * FROM points_ledger ORDER BY created_at`).all()) as any[];
}

describe("awardPoints", () => {
  beforeEach(async () => {
    await resetDb();
    await seedHousehold();
    await seedMember();
  });

  it("writes one row and increments the cached total", async () => {
    const result = await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work",
      points: 10,
      jobId: "job-1",
      actorId: "u-actor",
      source: "completion",
      note: "Completed a chore",
      now: "2026-05-01T12:00:00.000Z",
    });

    expect(result).toMatchObject({ awarded: true, pointsAwarded: 10 });
    expect(result.ledgerId).toMatch(/^pl-/);
    const rows = await ledgerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: result.ledgerId,
      household_id: "hh-award",
      user_id: "u-award",
      job_id: "job-1",
      kind: "work",
      points: 10,
      cycle: 0,
      actor_id: "u-actor",
      source: "completion",
      note: "Completed a chore",
    });
    expect(new Date(rows[0].created_at).toISOString()).toBe("2026-05-01T12:00:00.000Z");
    expect(await totalOf()).toBe(10);
  });

  it("treats a duplicate (jobId, kind, cycle) as a no-op", async () => {
    const first = await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work",
      points: 10,
      jobId: "job-1",
    });
    const second = await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work",
      points: 10,
      jobId: "job-1",
    });

    expect(first.awarded).toBe(true);
    expect(second).toEqual({ awarded: false, ledgerId: null, pointsAwarded: 0 });
    expect(await ledgerRows()).toHaveLength(1);
    expect(await totalOf()).toBe(10);
  });

  it("records a negative row and reduces the total", async () => {
    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work",
      points: 10,
      jobId: "job-1",
    });
    const penalty = await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "loss_penalty",
      points: -3,
      jobId: "job-2",
    });

    expect(penalty.pointsAwarded).toBe(-3);
    expect(await totalOf()).toBe(7);
  });

  it("records a zero-point row", async () => {
    const result = await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work",
      points: 0,
      jobId: "job-zero",
    });

    expect(result).toMatchObject({ awarded: true, pointsAwarded: 0 });
    expect(await ledgerRows()).toHaveLength(1);
    expect(await totalOf()).toBe(0);
  });

  it("writes nothing when points are disabled", async () => {
    await getDb()!
      .prepare(
        `INSERT INTO household_points_settings (household_id, points_enabled)
         VALUES ('hh-award', false)`,
      )
      .run();

    const result = await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work",
      points: 10,
      jobId: "job-1",
    });

    expect(result).toEqual({ awarded: false, ledgerId: null, pointsAwarded: 0 });
    expect(await ledgerRows()).toHaveLength(0);
    expect(await totalOf()).toBe(0);
  });

  it("writes nothing for a user who is not a member of the household", async () => {
    const result = await awardPoints({
      householdId: "hh-award",
      userId: "u-outsider",
      kind: "assignment",
      points: 5,
      jobId: "job-outsider",
    });

    expect(result).toEqual({ awarded: false, ledgerId: null, pointsAwarded: 0 });
    expect(await ledgerRows()).toHaveLength(0);
    expect(await totalOf()).toBe(0);
  });

  it("throws and rolls back when the membership update moves no row", async () => {
    await expect(
      withTx(async (tx) => {
        const failingUpdate = {
          prepare(sql: string) {
            if (sql.includes("UPDATE memberships")) {
              return { run: async () => ({ changes: 0, rowCount: 0 }) };
            }
            return tx.prepare(sql);
          },
        };
        return awardPoints({
          db: failingUpdate,
          householdId: "hh-award",
          userId: "u-award",
          kind: "work",
          points: 10,
          jobId: "job-rollback",
        });
      }),
    ).rejects.toThrow(/membership vanished/);

    expect(await ledgerRows()).toHaveLength(0);
    expect(await totalOf()).toBe(0);
  });

  it("keeps the ledger sum equal to the cached total after a mix", async () => {
    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work",
      points: 10,
      jobId: "job-1",
    });
    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "assignment",
      points: 2,
      jobId: "job-1",
    });
    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "loss_penalty",
      points: -3,
      jobId: "job-2",
    });
    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "adjustment",
      points: 0,
    });

    const sum = (await getDb()!
      .prepare(`SELECT sum(points)::int AS n FROM points_ledger WHERE user_id = 'u-award'`)
      .get()) as any;
    expect(sum.n).toBe(9);
    expect(await totalOf()).toBe(9);
  });
});
