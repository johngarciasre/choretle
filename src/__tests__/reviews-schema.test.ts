/**
 * P0 of the ownership-reviews plan: migration 005, with the current head (006)
 * re-run checked at the end.
 *
 * Schema-level assertions only: every column the review writers read, the three
 * checks, the partial unique index that stops a second pending request of one
 * kind from stacking on a job, and the two plain indexes. The last case runs the
 * current head migration (006) twice on the same database, which the reviewer
 * will do on a fresh PGlite instance; re-running 005 after 006 would re-add the
 * obsolete label check against user-id data.
 *
 * `reviews` has no foreign keys (house-wide decision), so these rows are built
 * directly with arbitrary job/household ids.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach } from "vitest";
import { resetDb, getDb } from "@/db";

const POINTS_MIGRATION = path.join(process.cwd(), "db", "migrations", "006_points_economy.sql");

async function columns(table: string): Promise<string[]> {
  const rows = (await getDb()!
    .prepare(`SELECT column_name FROM information_schema.columns WHERE table_name = ?`)
    .all(table)) as any[];
  return rows.map((row) => row.column_name);
}

let seq = 0;

/** Insert a review with a unique id and job, defaulting to a pending completion. */
async function insertReview(overrides: Record<string, any> = {}): Promise<Record<string, any>> {
  seq += 1;
  const row: Record<string, any> = {
    id: `rev-schema-${seq}-${crypto.randomUUID()}`,
    job_id: `job-schema-${seq}`,
    household_id: "hh-schema",
    status: "pending",
    ...overrides,
  };
  const keys = Object.keys(row);
  await getDb()!
    .prepare(
      `INSERT INTO reviews (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
    )
    .run(...keys.map((key) => row[key]));
  return row;
}

describe("reviews schema (migrations 005 and 006)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("adds the seven columns migration 005 introduces", async () => {
    const cols = await columns("reviews");
    for (const column of [
      "kind",
      "requested_by",
      "from_assignee",
      "to_assignee",
      "decision_source",
      "decided_at",
      "expires_at",
    ]) {
      expect(cols).toContain(column);
    }
  });

  it("defaults kind to completion", async () => {
    const row = await insertReview({ job_id: `job-default-${crypto.randomUUID()}` });
    const stored = (await getDb()!.prepare(`SELECT kind FROM reviews WHERE id = ?`).get(row.id)) as any;
    expect(stored.kind).toBe("completion");
  });

  it("accepts every decision status and rejects anything else", async () => {
    for (const status of ["pending", "approved", "rejected", "cancelled", "expired"]) {
      await insertReview({ status, job_id: `job-status-${status}-${crypto.randomUUID()}` });
    }
    await expect(insertReview({ status: "nonsense" })).rejects.toThrow();
  });

  it("records provenance as a user id and constrains decision_role", async () => {
    // 006 drops the four-label check: decision_source is now the decider's user id.
    await insertReview({ decision_source: "u-decided-by", job_id: `job-source-${crypto.randomUUID()}` });

    for (const role of ["leader", "helper", "owner", "requester", "system", null]) {
      await insertReview({ decision_role: role, job_id: `job-role-${crypto.randomUUID()}` });
    }
    await expect(insertReview({ decision_role: "nobody" })).rejects.toThrow();
  });

  it("refuses a second pending row of the same kind on one job, but not a resolved one plus a new pending", async () => {
    const jobId = `job-unique-${crypto.randomUUID()}`;
    await insertReview({ job_id: jobId, kind: "takeover", status: "pending" });

    // Same job, same kind, still pending: refused.
    await expect(
      insertReview({ job_id: jobId, kind: "takeover", status: "pending" }),
    ).rejects.toThrow();

    // A different kind is a different request, so it is allowed.
    await insertReview({ job_id: jobId, kind: "completion", status: "pending" });

    // Resolve the takeover, then a new request is allowed immediately.
    await getDb()!
      .prepare(`UPDATE reviews SET status = 'rejected' WHERE job_id = ? AND kind = 'takeover'`)
      .run(jobId);
    await insertReview({ job_id: jobId, kind: "takeover", status: "pending" });
  });

  it("constrains kind to completion or takeover", async () => {
    await insertReview({ kind: "takeover", job_id: `job-kind-takeover-${crypto.randomUUID()}` });
    await expect(insertReview({ kind: "nonsense" })).rejects.toThrow();
  });

  it("creates the household-pending and expiry indexes", async () => {
    const pending = (await getDb()!
      .prepare(`SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_reviews_household_pending'`)
      .get()) as any;
    expect(pending?.indexdef).toContain("(household_id, status, kind)");

    const expiry = (await getDb()!
      .prepare(`SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_reviews_expiry'`)
      .get()) as any;
    expect(expiry?.indexdef).toContain("(expires_at)");
    expect(expiry?.indexdef).toContain("status = 'pending'");
    expect(expiry?.indexdef).toContain("kind = 'takeover'");
  });

  it("is safe to execute twice on the same database", async () => {
    const sql = fs.readFileSync(POINTS_MIGRATION, "utf8");
    // 006 is the current head; running it twice more must be a no-op rather
    // than a duplicate-column/constraint/index error. The historical 005 is not
    // re-run: after 006 its decision_source check is obsolete and must not come
    // back against user-id data.
    await expect(getDb()!.exec(sql)).resolves.toBeUndefined();
    await expect(getDb()!.exec(sql)).resolves.toBeUndefined();

    // The schema is still the whole one the writers expect, not a half-applied
    // one: a dropped check or index would survive an exec that only re-adds
    // columns, so assert every piece, not a sample.
    const cols = await columns("reviews");
    for (const column of [
      "kind",
      "requested_by",
      "from_assignee",
      "to_assignee",
      "decision_source",
      "decision_role",
      "decided_at",
      "expires_at",
    ]) {
      expect(cols).toContain(column);
    }

    await expect(insertReview({ status: "nonsense" })).rejects.toThrow();
    await expect(insertReview({ kind: "nonsense" })).rejects.toThrow();
    await expect(insertReview({ decision_role: "nobody" })).rejects.toThrow();
    // A user id is a valid source now.
    await insertReview({ decision_source: "u-decided-by", job_id: `job-source-rerun-${crypto.randomUUID()}` });

    const unique = (await getDb()!
      .prepare(`SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_reviews_pending_kind'`)
      .get()) as any;
    expect(unique?.indexdef).toContain("UNIQUE");
    const uniqueDef = unique?.indexdef ?? "";
    // The predicate is the guard, not just the name: a re-run that rebuilt this
    // as a full unique index would change what it means.
    expect(uniqueDef).toContain("status = 'pending'");

    const pending = (await getDb()!
      .prepare(`SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_reviews_household_pending'`)
      .get()) as any;
    expect(pending?.indexdef).toContain("(household_id, status, kind)");

    const expiry = (await getDb()!
      .prepare(`SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_reviews_expiry'`)
      .get()) as any;
    const expiryDef = expiry?.indexdef ?? "";
    expect(expiryDef).toContain("(expires_at)");
    // Takeover-only and pending-only: expiry must never scan completion rows.
    expect(expiryDef).toContain("status = 'pending'");
    expect(expiryDef).toContain("kind = 'takeover'");
  });
});
