/**
 * P0 of the points economy: one writer for `lost`, and the P2 contract for
 * which losses are penalty-eligible.
 *
 * Administrative losses (`slate_inactive`, `removed_from_slate`) are neutral:
 * they move no points and pay no fee. Retirement and reconcile both go through
 * `resolveLostJob` so the reason and the history row cannot drift.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { TestHarness } from "./integration/harness";
import { resetDb, getDb } from "@/db";
import { signInAndGetHousehold } from "./integration/fixtures";
import { isPenaltyLossReason, resolveLostJob, type LossReason } from "@/lib/jobLoss";

async function jobRow(jobId: string): Promise<any> {
  return await getDb()!.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
}

async function historyFor(jobId: string): Promise<any[]> {
  return (await getDb()!
    .prepare(`SELECT action, details, user_id FROM job_history WHERE job_id = ? ORDER BY created_at`)
    .all(jobId)) as any[];
}

describe("job loss", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("only superseded and stale losses are penalty-eligible", () => {
    const penalty: LossReason[] = ["superseded", "stale"];
    const administrative: LossReason[] = ["slate_inactive", "removed_from_slate"];

    for (const reason of penalty) expect(isPenaltyLossReason(reason)).toBe(true);
    for (const reason of administrative) expect(isPenaltyLossReason(reason)).toBe(false);
    expect(isPenaltyLossReason("something_else")).toBe(false);
  });

  it("marks an open job lost with its reason, and is idempotent", async () => {
    const harness = new TestHarness();
    await signInAndGetHousehold(harness);
    const created = await harness.invokeHandler("/api/jobs", "POST", { name: "Forgotten chore" });
    const jobId = created.body.id;

    expect(await resolveLostJob(getDb(), jobId, "superseded")).toBe(true);

    const row = await jobRow(jobId);
    expect(row.status).toBe("lost");
    expect((await historyFor(jobId))[0]).toMatchObject({
      action: "lost",
      details: "superseded",
      user_id: null,
    });

    // A second writer loses the race and writes nothing.
    expect(await resolveLostJob(getDb(), jobId, "superseded")).toBe(false);
    expect(await historyFor(jobId)).toHaveLength(1);
  });

  it("never retires a done job", async () => {
    const harness = new TestHarness();
    const { userId } = await signInAndGetHousehold(harness);
    const created = await harness.invokeHandler("/api/jobs", "POST", {
      name: "Finished chore", points: 5, assignedTo: userId,
    });
    const jobId = created.body.id;
    await harness.invokeHandler("/api/jobs/[jobId]", "PUT", { status: "done" }, { jobId });

    expect(await resolveLostJob(getDb(), jobId, "stale")).toBe(false);
    expect((await jobRow(jobId)).status).toBe("done");
  });
});
