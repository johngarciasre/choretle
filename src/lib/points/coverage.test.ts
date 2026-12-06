import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { allocateCoverageOldestFirst, allocateCoverageToRow } from "./coverage";

async function seed(): Promise<void> {
  await getDb()!.exec(
    `INSERT INTO households (id, name, slug) VALUES ('hh-cov', 'C', 'c');
     INSERT INTO users (id, email, name) VALUES ('u-cov', 'cov@test', 'Cov');
     INSERT INTO memberships (id, household_id, user_id, role, points_total)
     VALUES ('m-cov', 'hh-cov', 'u-cov', 'child', -20);`,
  );
}

async function addDebit(
  id: string,
  kind: string,
  points: number,
  createdAt: string,
  covered = 0,
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO points_ledger
         (id, household_id, user_id, kind, points, covered_points, created_at)
       VALUES (?, 'hh-cov', 'u-cov', ?, ?, ?, ?)`,
    )
    .run(id, kind, points, covered, createdAt);
}

async function row(id: string): Promise<any> {
  return await getDb()!.prepare(`SELECT * FROM points_ledger WHERE id = ?`).get(id);
}

describe("coverage allocation", () => {
  beforeEach(async () => {
    await resetDb();
    await seed();
  });

  it("covers uncovered debt oldest first and stops when the refund is used", async () => {
    await addDebit("pld-old", "loss_penalty", -5, "2026-01-01T00:00:00Z");
    await addDebit("pld-new", "loss_penalty", -5, "2026-01-02T00:00:00Z");

    const allocated = await allocateCoverageOldestFirst(getDb(), {
      householdId: "hh-cov",
      userId: "u-cov",
      type: "lost",
      refund: 7,
      byLedgerId: "pl-forgive",
      relation: "forgiveness",
    });

    expect(allocated).toBe(7);
    expect(await row("pld-old")).toMatchObject({ covered_points: 5, covered_by: "pl-forgive" });
    expect(await row("pld-new")).toMatchObject({ covered_points: 2, covered_by: "pl-forgive" });
  });

  it("skips a type that is not being forgiven", async () => {
    await addDebit("pld-lost", "loss_penalty", -5, "2026-01-01T00:00:00Z");
    await addDebit("pld-undo", "work_reversal", -5, "2026-01-02T00:00:00Z");

    const allocated = await allocateCoverageOldestFirst(getDb(), {
      householdId: "hh-cov",
      userId: "u-cov",
      type: "undos",
      refund: 3,
      byLedgerId: "pl-forgive",
      relation: "forgiveness",
    });

    expect(allocated).toBe(3);
    expect(await row("pld-lost")).toMatchObject({ covered_points: 0 });
    expect(await row("pld-undo")).toMatchObject({ covered_points: 3 });
  });

  it("allocates across all six kinds for type null", async () => {
    await addDebit("pld-lost", "loss_penalty", -5, "2026-01-01T00:00:00Z");
    await addDebit("pld-undo", "work_reversal", -5, "2026-01-02T00:00:00Z");

    const allocated = await allocateCoverageOldestFirst(getDb(), {
      householdId: "hh-cov",
      userId: "u-cov",
      type: null,
      refund: 8,
      byLedgerId: "pl-forgive",
      relation: "forgiveness",
    });

    expect(allocated).toBe(8);
    expect(await row("pld-lost")).toMatchObject({ covered_points: 5 });
    expect(await row("pld-undo")).toMatchObject({ covered_points: 3 });
  });

  it("refuses to mint when there is not enough uncovered debt", async () => {
    await addDebit("pld-old", "loss_penalty", -2, "2026-01-01T00:00:00Z");

    await expect(
      allocateCoverageOldestFirst(getDb(), {
        householdId: "hh-cov",
        userId: "u-cov",
        type: "lost",
        refund: 5,
        byLedgerId: "pl-forgive",
        relation: "amnesty",
      }),
    ).rejects.toThrow(/backed by debt/);
  });

  it("covers one row only for the automatic path, never more than its amount", async () => {
    await addDebit("pld-one", "loss_penalty", -5, "2026-01-01T00:00:00Z");

    expect(await allocateCoverageToRow(getDb(), "pld-one", 3, "pl-auto")).toBe(3);
    expect(await row("pld-one")).toMatchObject({ covered_points: 3, covered_by: "pl-auto" });

    await expect(allocateCoverageToRow(getDb(), "pld-one", 3, "pl-auto-2")).rejects.toThrow(
      /exceeds/,
    );
    // The single backref lives on the coverer; this helper writes no link row.
    const links = (await getDb()!
      .prepare(`SELECT * FROM points_ledger_links`)
      .all()) as any[];
    expect(links).toEqual([]);
  });
});

async function linkRows(): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT from_id, to_id, relation FROM points_ledger_links ORDER BY to_id, from_id`)
    .all()) as any[];
}

describe("coverage links", () => {
  beforeEach(async () => {
    await resetDb();
    await seed();
  });

  it("writes one link per covered debit with the coverer's kind", async () => {
    await addDebit("pld-old", "loss_penalty", -5, "2026-01-01T00:00:00Z");
    await addDebit("pld-new", "loss_penalty", -5, "2026-01-02T00:00:00Z");

    await allocateCoverageOldestFirst(getDb(), {
      householdId: "hh-cov",
      userId: "u-cov",
      type: "lost",
      refund: 7,
      byLedgerId: "pl-forgive",
      relation: "amnesty",
    });

    expect(await linkRows()).toEqual([
      { from_id: "pl-forgive", to_id: "pld-new", relation: "amnesty" },
      { from_id: "pl-forgive", to_id: "pld-old", relation: "amnesty" },
    ]);
  });

  it("a second action covering different debt adds its own link", async () => {
    await addDebit("pld-old", "loss_penalty", -5, "2026-01-01T00:00:00Z");
    await addDebit("pld-new", "loss_penalty", -5, "2026-01-02T00:00:00Z");

    await allocateCoverageOldestFirst(getDb(), {
      householdId: "hh-cov",
      userId: "u-cov",
      type: "lost",
      refund: 3,
      byLedgerId: "pl-first",
      relation: "forgiveness",
    });
    await allocateCoverageOldestFirst(getDb(), {
      householdId: "hh-cov",
      userId: "u-cov",
      type: "lost",
      refund: 5,
      byLedgerId: "pl-second",
      relation: "forgiveness",
    });

    expect(await linkRows()).toEqual([
      { from_id: "pl-second", to_id: "pld-new", relation: "forgiveness" },
      { from_id: "pl-first", to_id: "pld-old", relation: "forgiveness" },
      { from_id: "pl-second", to_id: "pld-old", relation: "forgiveness" },
    ]);
  });

  it("writes no link for a zero refund", async () => {
    await addDebit("pld-old", "loss_penalty", -5, "2026-01-01T00:00:00Z");

    expect(
      await allocateCoverageOldestFirst(getDb(), {
        householdId: "hh-cov",
        userId: "u-cov",
        type: "lost",
        refund: 0,
        byLedgerId: "pl-forgive",
        relation: "amnesty",
      }),
    ).toBe(0);
    expect(await linkRows()).toEqual([]);
  });
});
