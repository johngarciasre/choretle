#!/usr/bin/env node
/**
 * DB-level proof for the tick storm (plan §6 / O14).
 *
 * k6 can only show that the forced-tick HTTP calls returned 200. The actual
 * claim protocol lives in Postgres, so this verifier reads the tables directly
 * (direct `pg` connection; scripts may do that, app code may not).
 *
 *   DATABASE_URL=postgres://choretle:choretle@localhost:5433/choretle \
 *     node deploy/loadtest/verify-tick-storm.mjs
 *
 * Asserts, against the current database:
 *   1. sum(scheduler_runs.units_done) equals the household count (each
 *      household-day ran exactly once, across however many racing replicas);
 *   2. every household has exactly one run_units row for its own local day;
 *   3. no run_units row is left `running`;
 *   4. no duplicate (household_id, local_date, slot) — the unique key backs it;
 *   5. a fresh P5a seed means generation creates **0** new jobs: the seeder
 *      already wrote today's lists and D21 never tops up an existing list.
 *
 * Options:
 *   --households <N>    expected household count (default: count from the DB)
 *
 * Run this against a **fresh seed**: every assertion is for the current day and
 * the current database, so a re-run on a used database cannot PASS and the flag
 * that tried to scope by `--since` was removed rather than pretending otherwise.
 * Recreate the database (`down -v`, migrate, `loadseed`) before another storm.
 *
 * Exit code 0 = PASS, 1 = a failed assertion, 2 = could not inspect.
 */
import dotenv from "dotenv";

const fileEnv = dotenv.config({ path: ".env.local", processEnv: {}, quiet: true }).parsed ?? {};
const env = (key) => process.env[key] ?? fileEnv[key];

function parseArgs(argv) {
  const options = { households: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      i += 1;
      return value;
    };
    if (arg === "--households") options.households = Number(next());
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: DATABASE_URL=postgres://... node deploy/loadtest/verify-tick-storm.mjs\n" +
          "       [--households <N>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (options.households !== null && (!Number.isInteger(options.households) || options.households < 1)) {
    throw new Error("--households must be a positive integer");
  }
  return options;
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`[verify-tick-storm] ${err instanceof Error ? err.message : err}`);
  process.exit(2);
}

if (process.env.PGLITE_PATH || env("PGLITE_PATH")) {
  console.error("[verify-tick-storm] Refusing to run with PGLITE_PATH set; this proves real Postgres concurrency.");
  process.exit(2);
}
const databaseUrl = env("DATABASE_URL");
if (!databaseUrl) {
  console.error("[verify-tick-storm] No DATABASE_URL (env or .env.local).");
  process.exit(2);
}

const results = [];
function assert(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail });
}

async function main() {
  const mod = await import("pg");
  const pg = mod.default ?? mod;
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  const label = databaseUrl.replace(/\/\/[^@/]*@/, "//***@");
  console.log(`[verify-tick-storm] ${label}`);

  try {
    const households = Number(
      (await client.query("select count(*)::int as n from households")).rows[0].n,
    );
    const expected = options.households ?? households;
    assert("database has households", households > 0, `${households} households`);
    assert(
      "expected household count matches the database",
      expected === households,
      `expected ${expected}, database ${households}`,
    );

    const runs = (
      await client.query(
        `select count(*)::int as runs,
                coalesce(sum(units_planned), 0)::int as planned,
                coalesce(sum(units_done), 0)::int as done,
                coalesce(sum(units_failed), 0)::int as failed,
                coalesce(sum(jobs_created), 0)::int as jobs_created
           from scheduler_runs`,
      )
    ).rows[0];

    assert("at least one tick ran", runs.runs > 0, `${runs.runs} scheduler_runs`);
    assert(
      "sum(units_done) == household count",
      runs.done === households,
      `${runs.done} done / ${households} households`,
    );
    assert(
      "sum(units_planned) == household count",
      runs.planned === households,
      `${runs.planned} planned / ${households} households`,
    );
    assert("no failed units", runs.failed === 0, `${runs.failed} failed`);
    assert(
      "generation created 0 new jobs (P5a seed already wrote today; D21 never tops up)",
      runs.jobs_created === 0,
      `${runs.jobs_created} jobs_created`,
    );

    const totalUnits = Number(
      (await client.query("select count(*)::int as n from run_units")).rows[0].n,
    );
    const running = Number(
      (await client.query("select count(*)::int as n from run_units where status = 'running'")).rows[0].n,
    );
    const duplicates = (
      await client.query(
        `select household_id, local_date, slot, count(*)::int as n
           from run_units
          group by household_id, local_date, slot
         having count(*) > 1`,
      )
    ).rows;
    const missing = (
      await client.query(
        `select count(*)::int as n
           from households h
          where not exists (
            select 1 from run_units u
             where u.household_id = h.id
               and u.slot = 'day'
               and u.local_date = to_char(now() at time zone coalesce(h.timezone, 'UTC'), 'YYYY-MM-DD')
          )`,
      )
    ).rows[0].n;

    assert(
      "every household has exactly one run_units row",
      totalUnits === households,
      `${totalUnits} run_units rows / ${households} households`,
    );
    assert("every household has a unit for its current local day", missing === 0, `${missing} missing`);
    assert("no unit is left running", running === 0, `${running} running`);
    assert(
      "no duplicate (household_id, local_date, slot)",
      duplicates.length === 0,
      duplicates.length === 0
        ? "none"
        : duplicates
            .slice(0, 5)
            .map((row) => `${row.household_id}/${row.local_date}/${row.slot} x${row.n}`)
            .join(", "),
    );

    const statuses = (
      await client.query("select status, count(*)::int as n from run_units group by status order by status")
    ).rows;
    console.log("[verify-tick-storm] unit statuses: " + statuses.map((row) => `${row.status}=${row.n}`).join(", "));
    console.log(
      `[verify-tick-storm] runs=${runs.runs} planned=${runs.planned} done=${runs.done} ` +
        `failed=${runs.failed} jobs_created=${runs.jobs_created}`,
    );
  } finally {
    client.release();
    await pool.end();
  }
}

function printAndExit() {
  let failed = 0;
  for (const result of results) {
    const mark = result.ok ? "PASS" : "FAIL";
    if (!result.ok) failed += 1;
    console.log(`[verify-tick-storm] ${mark} ${result.name} (${result.detail})`);
  }
  if (failed > 0) {
    console.error(`[verify-tick-storm] ${failed} assertion(s) failed`);
    process.exit(1);
  }
  console.log("[verify-tick-storm] PASS: the storm ran every household-day exactly once.");
}

try {
  await main();
  printAndExit();
} catch (err) {
  console.error(`[verify-tick-storm] could not inspect the database: ${err instanceof Error ? err.message : err}`);
  process.exit(2);
}
