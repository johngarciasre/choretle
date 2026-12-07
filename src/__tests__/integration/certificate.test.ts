/**
 * P4 integration: the printable certificate route (seasons & awards plan
 * S10/S11). It renders server-side HTML from the frozen `award_results` rows of
 * a closed period; open/unknown periods, non-participants and a disabled
 * household all answer 404.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./harness";
import { addHouseholdMember, signInAndGetHousehold } from "./fixtures";

async function seedPeriod(
  householdId: string,
  {
    id = `ap-${crypto.randomUUID()}`,
    seasonIndex = 2,
    startsOn = "2026-03-02",
    endsOn = "2026-03-15",
    closedAt = "2026-03-16T04:00:00.000Z" as string | null,
  } = {},
): Promise<string> {
  await getDb()!
    .prepare(
      `INSERT INTO award_periods (id, household_id, season_index, starts_on, ends_on, closed_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(id, householdId, seasonIndex, startsOn, endsOn, closedAt);
  return id;
}

async function seedResult(
  householdId: string,
  periodId: string,
  userId: string,
  award: string,
  netPoints: number,
  tasksCompleted: number,
  rank: number | null,
): Promise<void> {
  await getDb()!
    .prepare(
      `INSERT INTO award_results
         (id, period_id, household_id, user_id, net_points, tasks_completed, rank, award)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `ar-${crypto.randomUUID()}`,
      periodId,
      householdId,
      userId,
      netPoints,
      tasksCompleted,
      rank,
      award,
    );
}

function certificate(harness: TestHarness, periodId: string, userId: string) {
  return harness.invokeHandler(
    "/seasons/[id]/certificate/[userId]",
    "GET",
    undefined,
    { id: periodId, userId },
  );
}

beforeEach(async () => {
  await resetDb();
});

describe("GET /seasons/[id]/certificate/[userId]", () => {
  it("renders a printable HTML certificate for a closed-season participant", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);

    await getDb()!
      .prepare(`UPDATE households SET name = ? WHERE id = ?`)
      .run("The <Lovelaces> & Co", householdId);
    await getDb()!.prepare(`UPDATE users SET name = ? WHERE id = ?`).run("Ada <3", userId);
    await getDb()!
      .prepare(`UPDATE memberships SET points_total = 128 WHERE user_id = ? AND household_id = ?`)
      .run(userId, householdId);

    const periodId = await seedPeriod(householdId);
    await seedResult(householdId, periodId, userId, "champion", 42, 7, 1);
    await seedResult(householdId, periodId, userId, "unicorn", 42, 7, null);
    await seedResult(householdId, periodId, userId, "participation", 42, 7, null);

    const res = await certificate(harness, periodId, userId);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");

    const html = res.body as string;
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain("The &lt;Lovelaces&gt; &amp; Co");
    expect(html).toContain("Ada &lt;3");
    expect(html).toContain("Season 2");
    expect(html).toContain("2026-03-02 – 2026-03-15");
    expect(html).toMatch(/class="headline">42</);
    expect(html).toContain("Running balance: 128 points");
    expect(html).toContain("Gold — Season Champion");
    expect(html).toContain("Unicorn — Most Management Points");
    expect(html).toContain("@media print");
  });

  it("still serves a certificate for a member removed after the season closed", async () => {
    const harness = new TestHarness();
    const { householdId } = await signInAndGetHousehold(harness);

    const departedId = await addHouseholdMember(householdId, "child", "Departed <Kid>");
    const periodId = await seedPeriod(householdId, { id: "ap-departed", seasonIndex: 4 });
    await seedResult(householdId, periodId, departedId, "champion", 42, 7, 1);
    await seedResult(householdId, periodId, departedId, "participation", 42, 7, null);

    // The membership row is gone, but the frozen award_results snapshot remains.
    await getDb()!
      .prepare(`DELETE FROM memberships WHERE user_id = ? AND household_id = ?`)
      .run(departedId, householdId);

    const res = await certificate(harness, periodId, departedId);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");

    const html = res.body as string;
    expect(html).toContain("Departed &lt;Kid&gt;");
    expect(html).toContain("Season 4");
    expect(html).toMatch(/class="headline">42</);
    expect(html).toContain("Gold — Season Champion");
    expect(html).not.toContain("Running balance");

    // The ceremony still lists the departed member, so its Certificate link works.
    const ceremony = await harness.invokeHandler("/api/seasons/[id]", "GET", undefined, {
      id: periodId,
    });
    expect(ceremony.status).toBe(200);
    const listed = [
      ...(ceremony.body.podium ?? []),
      ...(ceremony.body.participation ?? []),
    ].map((row: { userId: string }) => row.userId);
    expect(listed).toContain(departedId);
  });

  it("is 404 for an open period, an unknown period and a non-participant", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);

    const openId = await seedPeriod(householdId, { id: "ap-open", closedAt: null });
    await seedResult(householdId, openId, userId, "participation", 1, 0, null);
    expect((await certificate(harness, openId, userId)).status).toBe(404);

    expect((await certificate(harness, "ap-missing", userId)).status).toBe(404);

    const closedId = await seedPeriod(householdId, { id: "ap-closed", seasonIndex: 3 });
    await seedResult(householdId, closedId, userId, "participation", 1, 0, null);
    const outsider = await addHouseholdMember(householdId, "child", "No Awards");
    expect((await certificate(harness, closedId, outsider)).status).toBe(404);
  });

  it("is the uniform 404 HTML for another household's period", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);

    const other = new TestHarness();
    const { householdId: otherHouseholdId, userId: otherUserId } =
      await signInAndGetHousehold(other, "other-certificates@choretle.dev");
    const otherPeriodId = await seedPeriod(otherHouseholdId, {
      id: "ap-other-household",
    });
    await seedResult(otherHouseholdId, otherPeriodId, otherUserId, "champion", 9, 3, 1);

    const res = await certificate(harness, otherPeriodId, otherUserId);
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.body).toContain("Not found");
  });

  it("is 404 once the ceremony gate is off", async () => {
    const harness = new TestHarness();
    const { householdId, userId } = await signInAndGetHousehold(harness);
    const periodId = await seedPeriod(householdId);
    await seedResult(householdId, periodId, userId, "participation", 1, 0, null);

    await getDb()!
      .prepare(`UPDATE household_points_settings SET awards_enabled = false WHERE household_id = ?`)
      .run(householdId);
    expect((await certificate(harness, periodId, userId)).status).toBe(404);
  });

  it("is 401 without a session", async () => {
    expect(
      (await certificate(new TestHarness(), "ap-anything", "dev-user-anything")).status,
    ).toBe(401);
  });
});
