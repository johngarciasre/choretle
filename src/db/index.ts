/**
 * Database access layer — Postgres only.
 *
 * The app talks to Postgres through a tiny async shim that keeps the shape the
 * rest of the code already uses (`db.prepare(sql).get/all/run`), so a call site
 * only ever needed `await` added. `prepare()` itself stays synchronous: the
 * driver is resolved lazily on first execution.
 *
 * Drivers:
 *   - `pg`      when DATABASE_URL is set (dev, demo, production)
 *   - `PGlite`  in tests (NODE_ENV=test) or when PGLITE_PATH is set — real
 *               Postgres compiled to wasm, no container needed
 */

import fs from "node:fs";
import path from "node:path";
import { APP_DB_ROLE, currentTenant } from "./tenant";

export type Row = Record<string, any>;

export interface RunResult {
  rowCount: number;
  /** Legacy call sites used `.changes` for existence checks. */
  changes: number;
}

export interface Stmt {
  get(...params: any[]): Promise<Row | undefined>;
  all(...params: any[]): Promise<Row[]>;
  run(...params: any[]): Promise<RunResult>;
}

export interface QueryResult {
  rows: Row[];
  rowCount: number;
}

export type QueryFn = (text: string, params?: any[]) => Promise<QueryResult>;

export class Db {
  private bound: QueryFn | null;

  constructor(
    private readonly resolve: () => Promise<Driver>,
    bound?: QueryFn,
  ) {
    this.bound = bound ?? null;
  }

  private queryFn(): QueryFn {
    if (this.bound) return this.bound;
    return async (text, params) => {
      const driver = await this.resolve();
      const tenant = currentTenant();
      // Outside a tenant scope (sign-in, session lookup, migrations) statements
      // run as the owner; inside one they run in a transaction that sets
      // app.household_id and switches to the RLS-bound role.
      return tenant ? driver.queryAsTenant(text, params, tenant) : driver.query(text, params);
    };
  }

  prepare(sql: string): Stmt {
    const text = toPgPlaceholders(sql);
    return {
      get: async (...params) => {
        const res = await this.queryFn()(text, params);
        return res.rows[0];
      },
      all: async (...params) => {
        const res = await this.queryFn()(text, params);
        return res.rows;
      },
      run: async (...params) => {
        const res = await this.queryFn()(text, params);
        return { rowCount: res.rowCount, changes: res.rowCount };
      },
    };
  }

  query(text: string, params: any[] = []): Promise<QueryResult> {
    return this.queryFn()(text, params);
  }

  async exec(text: string): Promise<void> {
    if (this.bound) {
      await this.bound(text);
      return;
    }
    await (await this.resolve()).exec(text);
  }
}

interface Driver {
  query: QueryFn;
  queryAsTenant(text: string, params: any[] | undefined, householdId: string): Promise<QueryResult>;
  exec(text: string): Promise<void>;
  transaction<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/**
 * Convert `?` placeholders to `$1..$n`, skipping quoted text so a `?` inside a
 * string literal or a `"quoted"` identifier is never rewritten.
 */
export function toPgPlaceholders(sql: string): string {
  let out = "";
  let index = 0;
  let n = 0;

  while (index < sql.length) {
    const ch = sql[index];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      index += 1;
      while (index < sql.length) {
        out += sql[index];
        if (sql[index] === quote) {
          if (sql[index + 1] === quote) {
            out += sql[index + 1];
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    if (ch === "-" && sql[index + 1] === "-") {
      const end = sql.indexOf("\n", index);
      if (end === -1) {
        out += sql.slice(index);
        break;
      }
      out += sql.slice(index, end);
      index = end;
      continue;
    }
    if (ch === "?") {
      n += 1;
      out += `$${n}`;
      index += 1;
      continue;
    }
    out += ch;
    index += 1;
  }

  return out;
}

// ─── Driver construction ────────────────────────────────────────────────────

// `db/index.ts` is compiled into the edge instrumentation graph (it is the
// source of the known Turbopack warning), so prom-client is loaded dynamically
// at first query — the same discipline as the logger import below. The promise
// is cached, so every statement after the first pays nothing.
type MetricsModule = typeof import("../lib/metrics");
let metricsModulePromise: Promise<MetricsModule> | null = null;
function loadMetrics(): Promise<MetricsModule> {
  return (metricsModulePromise ??= import("../lib/metrics"));
}

async function timedQuery<T>(
  op: "tenant" | "owner" | "tx",
  fn: () => Promise<T>,
): Promise<T> {
  const { timeQuery } = await loadMetrics();
  return timeQuery(op, fn);
}

/**
 * Postgres writes a UTC offset as `+00`, which `Date` rejects — it wants
 * `+00:00`. Without this normalisation every timestamptz read threw
 * `RangeError: Invalid time value` inside the type parser.
 */
export function timestamptzToIso(value: string, assumeUtc = false): string {
  const isoish = value.replace(" ", "T");
  const withZone = /[+-]\d{2}$/.test(isoish)
    ? isoish.replace(/([+-]\d{2})$/, "$1:00")
    : assumeUtc
      ? `${isoish}Z`
      : isoish;
  const parsed = new Date(withZone);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`unparseable timestamp from Postgres: ${value}`);
  }
  return parsed.toISOString();
}

function connectViaPg(): Promise<Driver> {
  return (async () => {
    const mod: any = await import("pg");
    const pg = mod.default ?? mod;

    // Keep the JSON contract the app already had: numbers for counts, ISO
    // strings for timestamps, plain dates as `YYYY-MM-DD`.
    pg.types.setTypeParser(20, (v: string) => Number(v));
    pg.types.setTypeParser(21, (v: string) => Number(v));
    pg.types.setTypeParser(1700, (v: string) => Number(v));
    pg.types.setTypeParser(1082, (v: string) => v);
    pg.types.setTypeParser(1114, (v: string) => timestamptzToIso(v, true));
    pg.types.setTypeParser(1184, (v: string) => timestamptzToIso(v));

    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      max: Number(process.env.PG_POOL_MAX || 10),
    });

    // Scrape-time gauges, registered next to the pool they read. PGlite never
    // constructs this driver, so the gauges simply do not exist there.
    (await loadMetrics()).registerPoolGauges(pool);

    const query: QueryFn = async (text, params) =>
      timedQuery("owner", async () => {
        const res = await pool.query(text, params ?? []);
        return { rows: res.rows as Row[], rowCount: res.rowCount ?? 0 };
      });

    /** Scope a connection to one household for the rest of its transaction. */
    const applyTenant = async (
      client: { query: (text: string, params?: any[]) => Promise<any> },
      householdId: string,
    ) => {
      await client.query("select set_config('app.household_id', $1, true)", [householdId]);
      await client.query(`set local role ${APP_DB_ROLE}`);
    };

    return {
      query,
      queryAsTenant: async (text, params, householdId) =>
        timedQuery("tenant", async () => {
          const client = await pool.connect();
          try {
            await client.query("begin");
            await applyTenant(client, householdId);
            const res = await client.query(text, params ?? []);
            await client.query("commit");
            return { rows: res.rows as Row[], rowCount: res.rowCount ?? 0 };
          } catch (err) {
            await client.query("rollback").catch(() => {});
            throw err;
          } finally {
            client.release();
          }
        }),
      exec: async (text) => {
        const client = await pool.connect();
        try {
          await client.query(text);
        } finally {
          client.release();
        }
      },
      transaction: async (fn) => {
        const client = await pool.connect();
        const tenant = currentTenant();
        try {
          await client.query("begin");
          if (tenant) await applyTenant(client, tenant);
          const txQuery: QueryFn = async (text, params) =>
            timedQuery("tx", async () => {
              const res = await client.query(text, params ?? []);
              return { rows: res.rows as Row[], rowCount: res.rowCount ?? 0 };
            });
          const result = await fn(new Db(async () => driverPromiseForActive(), txQuery));
          await client.query("commit");
          return result;
        } catch (err) {
          await client.query("rollback");
          throw err;
        } finally {
          client.release();
        }
      },
      close: async () => {
        await pool.end();
      },
    };
  })();
}

// Transaction-scoped Db instances need a resolve() that never runs, because all
// their queries go through `bound`.
function driverPromiseForActive(): Promise<Driver> {
  return activeDriver();
}

function connectViaPGlite(): Promise<Driver> {
  return (async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const dataDir = process.env.PGLITE_PATH;
    const client = dataDir ? new PGlite(dataDir) : new PGlite();
    await (client as any).waitReady;

    const query: QueryFn = async (text, params) =>
      timedQuery("owner", async () => {
        const res = await client.query(text, params ?? []);
        return { rows: res.rows as Row[], rowCount: (res as any).affectedRows ?? 0 };
      });

    const applyTenant = async (tx: any, householdId: string) => {
      await tx.query("select set_config('app.household_id', $1, true)", [householdId]);
      await tx.query(`set local role ${APP_DB_ROLE}`);
    };

    return {
      query,
      queryAsTenant: async (text, params, householdId) =>
        timedQuery("tenant", async () => {
          let out: QueryResult | undefined;
          await client.transaction(async (tx: any) => {
            await applyTenant(tx, householdId);
            const res = await tx.query(text, params ?? []);
            out = { rows: res.rows as Row[], rowCount: (res as any).affectedRows ?? 0 };
          });
          return out ?? { rows: [], rowCount: 0 };
        }),
      exec: async (text) => {
        await client.exec(text);
      },
      transaction: async (fn) => {
        const tenant = currentTenant();
        let result!: unknown;
        await client.transaction(async (tx) => {
          if (tenant) await applyTenant(tx, tenant);
          const txQuery: QueryFn = async (text, params) =>
            timedQuery("tx", async () => {
              const res = await tx.query(text, params ?? []);
              return { rows: res.rows as Row[], rowCount: (res as any).affectedRows ?? 0 };
            });
          result = await fn(new Db(async () => driverPromiseForActive(), txQuery));
        });
        return result as any;
      },
      close: async () => {
        await client.close();
      },
    };
  })();
}

function shouldUsePGlite(): boolean {
  if (process.env.PGLITE_PATH) return true;
  if (process.env.NODE_ENV === "test") return true;
  return !process.env.DATABASE_URL;
}

// ─── Migrations ─────────────────────────────────────────────────────────────

const MIGRATIONS_DIR = path.join(process.cwd(), "db", "migrations");

export function migrationFiles(): string[] {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

export async function runMigrations(driver: Driver, quiet = false): Promise<string[]> {
  // Dynamic: `db/index.ts` is bundled into the edge instrumentation graph (the
  // known Turbopack warning); a static pino import would add to it.
  const log = quiet ? null : await import("../lib/logger.server");

  await driver.exec(
    "create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())",
  );

  const applied: string[] = [];
  for (const file of migrationFiles()) {
    const { rows } = await driver.query("select 1 from schema_migrations where version = $1", [file]);
    if (rows.length > 0) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    await driver.exec(
      `begin;\n${sql}\ninsert into schema_migrations (version) values ('${file.replace(/'/g, "''")}');\ncommit;`,
    );
    applied.push(file);
    if (log) {
      log.info(`[db] applied migration ${file}`);
    }
  }
  return applied;
}

/** Used by `npm run db:migrate` and by the app when AUTO_MIGRATE is on. */
export async function migrate(): Promise<string[]> {
  return runMigrations(await activeDriver(), true);
}

// ─── Singleton ──────────────────────────────────────────────────────────────

let driverPromise: Promise<Driver> | null = null;

function autoMigrateEnabled(): boolean {
  if (process.env.AUTO_MIGRATE === "1") return true;
  if (process.env.AUTO_MIGRATE === "0") return false;
  return process.env.NODE_ENV !== "production";
}

function activeDriver(): Promise<Driver> {
  if (!driverPromise) {
    driverPromise = (async () => {
      const driver = shouldUsePGlite() ? await connectViaPGlite() : await connectViaPg();
      if (autoMigrateEnabled()) {
        await runMigrations(driver, true);
      }
      return driver;
    })();
    driverPromise.catch(() => {
      driverPromise = null;
    });
  }
  return driverPromise;
}

const rootDb = new Db(activeDriver);

/** The app-wide handle. Synchronous; every statement returns a promise. */
export function getDb(): Db {
  return rootDb;
}

/** Kept for call sites that explicitly initialise; resolves the driver. */
export async function initDb(): Promise<Db> {
  await activeDriver();
  return rootDb;
}

export async function withTx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  return (await activeDriver()).transaction(fn);
}

const RESET_TABLES = [
  // The scheduler's own tables. Not tenant data, but they decide whether a day
  // is already planned, so a test that truncated everything else and left them
  // behind would find its first tick a no-op.
  "run_units",
  "scheduler_runs",
  "sessions",
  "device_enrollments",
  "household_links",
  "points_ledger_links",
  "points_ledger",
  "assignment_events",
  "coupons",
  "award_results",
  "award_periods",
  "household_points_settings",
  "slate_task_user_adjustments",
  "notifications",
  "notification_events",
  "memberships",
  "auth_identities",
  "invites",
  "reviews",
  "photos",
  "slate_tags",
  "task_tags",
  "tags",
  "swap_meet",
  "rotations",
  "reports",
  "job_history",
  "comments",
  "job_subtasks",
  "jobs",
  "list_tasks",
  "lists",
  "slate_tasks",
  "slates",
  "subtasks",
  "tasks",
  "team_members",
  "teams",
  "routines",
  "users",
  "households",
];

/** Truncate everything. Integration tests call this between cases. */
export async function resetDb(): Promise<void> {
  await rootDb.exec(`truncate table ${RESET_TABLES.join(", ")} cascade`);
}

export async function closeDb(): Promise<void> {
  if (!driverPromise) return;
  const driver = await driverPromise;
  await driver.close();
  driverPromise = null;
}

export function getDbSync(): Db | null {
  return rootDb;
}
