/**
 * P2b: amnesty and forgiveness allocation.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { awardPoints } from "./award";
import { forgivePoints } from "./forgiveness";

async function seed(): Promise<void> {
  await getDb()!
    .prepare(`INSERT INTO households (id, name, slug) VALUES ('hh-for', 'F', 'f')`)
    .run();
  await getDb()!
    .prepare(`INSERT INTO users (id, email, name) VALUES ('u-for', 'for@test', 'For')`)
    .run();
  await getDb()!
    .prepare(
      `INSERT INTO memberships (id, household_id, user_id, role, points_total)
       VALUES ('m-for', 'hh-for', 'u-for', 'child', 0)`,
    )
    .run();
}

async function configure(fullForgiveness: boolean): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO household_points_settings (household_id, full_forgiveness_enabled)
       VALUES ('hh-for', ?)
       ON CONFLICT (household_id) DO UPDATE SET full_forgiveness_enabled = excluded.full_forgiveness_enabled`,
    )
    .run(fullForgiveness);
}

async function award(kind: string, points: number): Promise<void> {
  const result = await awardPoints({
    householdId: "hh-for",
    userId: "u-for",
    kind: kind as any,
    points,
  });
  expect(result.awarded).toBe(true);
}

async function balance(): Promise<number> {
  const row = (await getDb()!
    .prepare(`SELECT points_total FROM memberships WHERE user_id = 'u-for'`)
    .get()) as any;
  return row.points_total;
}

async function rows(): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT * FROM points_ledger WHERE user_id = 'u-for' ORDER BY created_at, id`)
    .all()) as any[];
}

async function outstanding(type: "lost" | "undos" | null): Promise<number> {
  const kinds = type === "lost"
    ? ["loss_penalty"]
    : type === "undos"
      ? ["uncompletion_worker_penalty", "uncompletion_verifier_penalty", "work_reversal", "assignment_reversal", "verification_reversal"]
      : ["loss_penalty", "uncompletion_worker_penalty", "uncompletion_verifier_penalty", "work_reversal", "assignment_reversal", "verification_reversal"];
  const row = (await getDb()!
    .prepare(
      `SELECT coalesce(sum(abs(points) - covered_points), 0)::int AS n
         FROM points_ledger
        WHERE user_id = 'u-for' AND points < 0 AND covered_points < abs(points)
          AND kind IN (${kinds.map(() => "?").join(",")})`,
    )
    .get(...kinds)) as any;
  return row.n;
}

async function bob(): Promise<void> {
  await award("work", 30);
  await award("loss_penalty", -20);
  await award("work_reversal", -20);
}

describe("forgivePoints", () => {
  beforeEach(async () => {
    await resetDb();
    await seed();
    await configure(false);
  });

  it("amnesty on lost wipes to zero and leaves the other category outstanding", async () => {
    await bob();
    expect(await balance()).toBe(-10);

    const result = await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: "lost",
      amount: 0,
      actorId: "leader",
    });

    expect(result).toMatchObject({ applied: true, refund: 10, balance: 0, kind: "amnesty" });
    expect(await balance()).toBe(0);
    expect(await outstanding("lost")).toBe(10);
    expect(await outstanding("undos")).toBe(20);
    const amnesty = (await rows()).find((row) => row.kind === "amnesty")!;
    expect(amnesty.points).toBe(10);
    expect((await rows()).find((row) => row.kind === "loss_penalty")).toMatchObject({
      covered_points: 10,
      covered_by: amnesty.id,
    });
  });

  it("full forgiveness on lost may pass zero when the setting is on", async () => {
    await bob();
    await configure(true);

    const result = await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: "lost",
      amount: -1,
      actorId: "leader",
    });

    expect(result).toMatchObject({ applied: true, refund: 20, balance: 10, kind: "forgiveness" });
    expect(await balance()).toBe(10);
    expect(await outstanding("lost")).toBe(0);
    expect(await outstanding("undos")).toBe(20);
  });

  it("partial forgiveness is capped by the outstanding debt", async () => {
    await bob();
    await configure(true);

    const result = await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: null,
      amount: 5,
      actorId: "leader",
    });

    expect(result).toMatchObject({ applied: true, refund: 5, balance: -5 });
    expect(await outstanding(null)).toBe(35);
  });

  it("refuses full or partial forgiveness while the setting is off", async () => {
    await bob();

    for (const amount of [-1, 5]) {
      const result = await forgivePoints({
        householdId: "hh-for",
        userId: "u-for",
        type: "lost",
        amount,
        actorId: "leader",
      });
      expect(result).toMatchObject({
        applied: false,
        refund: 0,
        reason: "full_forgiveness_disabled",
      });
    }
    expect(await balance()).toBe(-10);
  });

  it("refuses when there is no outstanding debt", async () => {
    const result = await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: null,
      amount: 0,
      actorId: "leader",
    });

    expect(result).toMatchObject({ applied: false, refund: 0, reason: "no_outstanding" });
    expect(await rows()).toHaveLength(0);
  });

  it("makes amnesty a no-op on a non-negative balance", async () => {
    await award("work", 10);

    const result = await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: "lost",
      amount: 0,
      actorId: "leader",
    });

    expect(result).toMatchObject({ applied: false, refund: 0, balance: 10 });
    expect(await rows()).toHaveLength(1); // the work row only
  });

  it("a second amnesty only sees uncovered debt", async () => {
    await bob();

    const first = await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: null,
      amount: 0,
      actorId: "leader",
    });
    const second = await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: null,
      amount: 0,
      actorId: "leader",
    });

    expect(first.refund).toBe(10);
    expect(second).toMatchObject({ applied: false, refund: 0 });
    expect(await outstanding(null)).toBe(30);
    expect(await balance()).toBe(0);
  });

  it("allows self-forgiveness and keeps ledger parity", async () => {
    await bob();
    await configure(true);

    await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: "undos",
      amount: -1,
      actorId: "u-for",
    });

    const sum = (await getDb()!
      .prepare(`SELECT sum(points)::int AS n FROM points_ledger WHERE user_id = 'u-for'`)
      .get()) as any;
    expect(sum.n).toBe(await balance());
    expect(await balance()).toBe(10);
    const forgiveness = (await rows()).find((row) => row.kind === "forgiveness")!;
    const covered = (await rows())
      .filter((row) => row.covered_by === forgiveness.id)
      .reduce((total, row) => total + row.covered_points, 0);
    expect(covered).toBe(forgiveness.points);
  });

  it("links an explicit forgiveness to every debit it covers and leaves the single backref null", async () => {
    await bob();
    await configure(true);

    const result = await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: null,
      amount: -1,
      actorId: "leader",
    });
    expect(result).toMatchObject({ applied: true, refund: 40 });

    const ledger = await rows();
    const coverer = ledger.find((row) => row.kind === "forgiveness")!;
    expect(coverer.previous_transaction_id).toBeNull();
    const debits = ledger.filter((row) => row.covered_by === coverer.id);
    const links = (await getDb()!
      .prepare(
        `SELECT from_id, to_id, relation FROM points_ledger_links ORDER BY to_id`,
      )
      .all()) as any[];
    expect(links).toHaveLength(2);
    expect(new Set(links.map((link) => link.to_id))).toEqual(
      new Set(debits.map((row) => row.id)),
    );
    expect(links.every((link) => link.from_id === coverer.id && link.relation === "forgiveness")).toBe(
      true,
    );
  });

  it("a partial explicit cover links only the row it actually paid", async () => {
    await bob();

    const result = await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: "lost",
      amount: 0,
      actorId: "leader",
    });
    expect(result).toMatchObject({ applied: true, refund: 10, kind: "amnesty" });

    const ledger = await rows();
    const coverer = ledger.find((row) => row.kind === "amnesty")!;
    const links = (await getDb()!
      .prepare(`SELECT from_id, to_id, relation FROM points_ledger_links`)
      .all()) as any[];
    expect(links).toEqual([
      { from_id: coverer.id, to_id: ledger.find((row) => row.kind === "loss_penalty")!.id, relation: "amnesty" },
    ]);
  });

  it("writes no link when the action is a no-op", async () => {
    await award("work", 10);

    const result = await forgivePoints({
      householdId: "hh-for",
      userId: "u-for",
      type: "lost",
      amount: 0,
      actorId: "leader",
    });
    expect(result).toMatchObject({ applied: false, refund: 0 });
    expect(
      (await getDb()!.prepare(`SELECT * FROM points_ledger_links`).all()) as any[],
    ).toEqual([]);
  });
});
