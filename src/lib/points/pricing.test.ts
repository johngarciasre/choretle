import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";
import { loadPricingContext, pricingFor } from "./pricing";

async function seed(): Promise<void> {
  await getDb()!.prepare(`INSERT INTO households (id, name, slug) VALUES ('hh-price', 'P', 'p')`).run();
  await getDb()!
    .prepare(`INSERT INTO users (id, email, name) VALUES ('u-a', 'a@price.test', 'A')`)
    .run();
  await getDb()!
    .prepare(`INSERT INTO users (id, email, name) VALUES ('u-b', 'b@price.test', 'B')`)
    .run();
  await getDb()!
    .prepare(
      `INSERT INTO memberships (id, household_id, user_id, role, points_total, points_bonus_pct)
       VALUES ('m-a', 'hh-price', 'u-a', 'child', 0, 20),
              ('m-b', 'hh-price', 'u-b', 'child', 0, 0)`,
    )
    .run();
  await getDb()!
    .prepare(
      `INSERT INTO slate_task_user_adjustments (slate_task_id, user_id, adjustment)
       VALUES ('st-1', 'u-a', 5), ('st-1', 'u-b', -2)`,
    )
    .run();
}

describe("loadPricingContext", () => {
  beforeEach(async () => {
    await resetDb();
    await seed();
  });

  it("loads boosts and adjustments keyed for the caller", async () => {
    const context = await loadPricingContext(getDb(), "hh-price", ["st-1", "st-2"]);

    expect(context.boostEnabled).toBe(true);
    expect(context.boosts.get("u-a")).toBe(20);
    expect(context.boosts.get("u-b")).toBe(0);
    expect(context.adjustments.get("st-1:u-a")).toBe(5);
    expect(context.adjustments.get("st-1:u-b")).toBe(-2);
    expect(context.adjustments.has("st-2:u-a")).toBe(false);
  });

  it("returns empty maps when there is nothing to load", async () => {
    const context = await loadPricingContext(getDb(), "hh-price", []);

    expect(context.adjustments.size).toBe(0);
    expect(context.boosts.size).toBe(2);
  });

  it("prices through one closure: pool is zero, boost off is zero, maps apply", async () => {
    const context = await loadPricingContext(getDb(), "hh-price", ["st-1"]);
    const price = pricingFor(context);

    expect(price("st-1", null)).toEqual({ adjustment: 0, boostPct: 0 });
    expect(price("st-1", "u-a")).toEqual({ adjustment: 5, boostPct: 20 });
    expect(price("st-2", "u-a")).toEqual({ adjustment: 0, boostPct: 20 });

    context.boostEnabled = false;
    expect(price("st-1", "u-a")).toEqual({ adjustment: 5, boostPct: 0 });
  });

  it("reports boost off without discarding the stored percentages", async () => {
    await getDb()!
      .prepare(`INSERT INTO household_points_settings (household_id) VALUES ('hh-price')
                ON CONFLICT (household_id) DO NOTHING`)
      .run();
    await getDb()!
      .prepare(`UPDATE household_points_settings SET boost_enabled = false WHERE household_id = 'hh-price'`)
      .run();

    const context = await loadPricingContext(getDb(), "hh-price", ["st-1"]);
    expect(context.boostEnabled).toBe(false);
    expect(context.boosts.get("u-a")).toBe(20);
  });
});
