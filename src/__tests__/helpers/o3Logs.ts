/**
 * Shared O3 log-payload assertions for the P0 regression tests.
 *
 * Not named `*.test.ts`, so Vitest never runs it as a suite.
 */
import { expect } from "vitest";
import { getDb } from "@/db";

/** A pg-shaped error whose `detail`/`hint`/`where` still carry an id. */
export function poisonedPgError(id = "household-9f3c"): Error & {
  code: string;
  detail: string;
  hint: string;
  where: string;
} {
  return Object.assign(new Error("duplicate key value violates unique constraint"), {
    code: "23505",
    detail: `Key (id)=(${id}) already exists.`,
    hint: "poison-hint",
    where: "poison-where",
  });
}

/**
 * Route every statement matching `match` through a throwing query function while
 * leaving the rest of the database real (auth, fixtures, reset).
 */
export function poisonQuery(match: RegExp, error: Error): () => void {
  const db = getDb() as any;
  const original = db.queryFn;
  const originalQueryFn = original.bind(db);
  db.queryFn = () => {
    const run = originalQueryFn();
    return async (text: string, params: any[]) => {
      if (match.test(text)) throw error;
      return run(text, params);
    };
  };
  return () => {
    db.queryFn = original;
  };
}

const FORBIDDEN_KEYS = [
  "householdId",
  "household_id",
  "slateId",
  "slate_id",
  "jobId",
  "job_id",
  "userId",
  "user_id",
  "detail",
  "hint",
  "where",
];

/** Assert no id or raw pg-error field appears on any object argument of a log call. */
export function expectNoIds(call: unknown[], extraKeys: string[] = []): void {
  const keys = call.flatMap((arg) =>
    arg && typeof arg === "object" ? Object.keys(arg) : [],
  );
  for (const forbidden of [...FORBIDDEN_KEYS, ...extraKeys]) {
    expect(keys).not.toContain(forbidden);
  }
}
