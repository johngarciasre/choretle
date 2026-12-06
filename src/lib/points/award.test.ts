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
  return (await getDb()!.prepare(`SELECT * FROM points_ledger ORDER BY created_at, id`).all()) as any[];
}

async function configure(overrides: {
  negativeBalanceEnabled?: boolean;
  negativeFromLost?: boolean;
  negativeFromUndos?: boolean;
}): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO household_points_settings (household_id) VALUES ('hh-award')
       ON CONFLICT (household_id) DO NOTHING`,
    )
    .run();
  await getDb()!
    .prepare(
      `UPDATE household_points_settings
          SET negative_balance_enabled = ?,
              negative_from_lost = ?,
              negative_from_undos = ?
        WHERE household_id = 'hh-award'`,
    )
    .run(
      overrides.negativeBalanceEnabled ?? true,
      overrides.negativeFromLost ?? true,
      overrides.negativeFromUndos ?? true,
    );
}

async function setTotal(points: number): Promise<void> {
  await getDb()!
    .prepare(`UPDATE memberships SET points_total = ? WHERE user_id = 'u-award'`)
    .run(points);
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

  it("records a single previous transaction id when a writer supplies one", async () => {
    const work = await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work",
      points: 10,
      jobId: "job-chain",
    });
    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "assignment",
      points: 2,
      jobId: "job-chain",
      previousTransactionId: work.ledgerId,
    });

    const rows = await ledgerRows();
    expect(rows.find((row) => row.kind === "work")!.previous_transaction_id).toBeNull();
    expect(rows.find((row) => row.kind === "assignment")!.previous_transaction_id).toBe(
      work.ledgerId,
    );
  });

  it("does not write a link row on a no-op award", async () => {
    const first = await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work",
      points: 10,
      jobId: "job-noop",
    });
    const second = await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work",
      points: 10,
      jobId: "job-noop",
      previousTransactionId: first.ledgerId,
    });

    expect(second.awarded).toBe(false);
    const links = (await getDb()!
      .prepare(`SELECT * FROM points_ledger_links`)
      .all()) as any[];
    expect(links).toEqual([]);
    expect((await ledgerRows())[0].previous_transaction_id).toBeNull();
  });

  it("auto-forgives a new lost debit when the source is off, and marks it covered", async () => {
    await configure({ negativeFromLost: false });

    const result = await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "loss_penalty",
      points: -3,
    });

    expect(result).toMatchObject({ awarded: true, pointsAwarded: -3 });
    expect(await totalOf()).toBe(0);
    const rows = await ledgerRows();
    const debit = rows.find((row) => row.kind === "loss_penalty")!;
    const forgiveness = rows.find((row) => row.kind === "forgiveness")!;
    expect(debit).toMatchObject({ points: -3, covered_points: 3, covered_by: forgiveness.id });
    expect(forgiveness).toMatchObject({
      points: 3,
      source: "auto_forgiveness",
      actor_id: null,
      note: expect.stringContaining("negative_from_lost"),
    });
    // The single backref is the column; automatic coverage writes no link row.
    expect(forgiveness.previous_transaction_id).toBe(debit.id);
    expect(
      (await getDb()!.prepare(`SELECT * FROM points_ledger_links`).all()) as any[],
    ).toEqual([]);
    expect(rows.reduce((sum, row) => sum + row.points, 0)).toBe(await totalOf());
  });

  it("auto-forgives an undo debit under negative_from_undos", async () => {
    await configure({ negativeFromUndos: false });

    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "work_reversal",
      points: -4,
    });

    expect(await totalOf()).toBe(0);
    expect((await ledgerRows()).find((row) => row.kind === "forgiveness")).toMatchObject({
      points: 4,
      note: expect.stringContaining("negative_from_undos"),
    });
  });

  it("turns both sub-sources off with the parent switch", async () => {
    await configure({ negativeBalanceEnabled: false });

    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "loss_penalty",
      points: -3,
    });

    expect(await totalOf()).toBe(0);
    expect((await ledgerRows()).filter((row) => row.kind === "forgiveness")).toHaveLength(1);
  });

  it("leaves a debit alone when its source is on", async () => {
    await configure({ negativeFromLost: true });

    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "loss_penalty",
      points: -3,
    });

    expect(await totalOf()).toBe(-3);
    expect((await ledgerRows()).filter((row) => row.kind === "forgiveness")).toHaveLength(0);
  });

  it("forgives only the new row, not points already re-earned", async () => {
    await configure({ negativeFromLost: false });
    await setTotal(2);

    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "loss_penalty",
      points: -5,
    });

    expect(await totalOf()).toBe(0);
    const debit = (await ledgerRows()).find((row) => row.kind === "loss_penalty")!;
    expect(debit).toMatchObject({ points: -5, covered_points: 3 });
  });

  it("leaves prior debt untouched when a new debit is auto-forgiven", async () => {
    await configure({ negativeFromLost: true });
    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "loss_penalty",
      points: -2,
      jobId: "job-old",
    });
    await configure({ negativeFromLost: false });

    await awardPoints({
      householdId: "hh-award",
      userId: "u-award",
      kind: "loss_penalty",
      points: -5,
      jobId: "job-new",
    });

    expect(await totalOf()).toBe(-2);
    const rows = await ledgerRows();
    // Match the kind too: the auto-forgiveness row now carries the debit's
    // `job_id`, so `job_id` alone can select the +5 offset instead of the debit.
    const oldDebit = rows.find(
      (row) => row.job_id === "job-old" && row.kind === "loss_penalty",
    )!;
    const newDebit = rows.find(
      (row) => row.job_id === "job-new" && row.kind === "loss_penalty",
    )!;
    const forgiveness = rows.find(
      (row) => row.job_id === "job-new" && row.kind === "forgiveness",
    )!;
    expect(oldDebit).toMatchObject({ points: -2, covered_points: 0 });
    expect(newDebit).toMatchObject({ points: -5, covered_points: 5 });
    expect(newDebit.covered_by).toBe(forgiveness.id);
    expect(forgiveness).toMatchObject({
      kind: "forgiveness",
      job_id: "job-new",
      cycle: 0,
      points: 5,
      source: "auto_forgiveness",
    });
    expect(rows.reduce((sum, row) => sum + row.points, 0)).toBe(await totalOf());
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
