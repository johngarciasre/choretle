#!/usr/bin/env node
/**
 * Bulk load seeder for the pressure rig (plan §6 / O14).
 *
 *   DATABASE_URL=postgres://... node scripts/loadseed.mjs --households 1000
 *   DATABASE_URL=postgres://... node scripts/loadseed.mjs --households 20 \
 *     --out /tmp/opencode/users-20.json --timing
 *
 * This is the first real execution of `seed.mjs`'s `pg` branch: a load rig
 * exists to prove real Postgres concurrency, so it refuses to run on PGlite.
 *
 * Idempotent and non-destructive: every household it owns is named
 * `seed-load-<n>` and only rows scoped to that prefix are deleted and rebuilt.
 * Demo/`seed-*` data is never touched.
 *
 * Each household is one transaction. Inserts are batched multi-row statements
 * so 1000 households do not become 30k round trips.
 *
 * The manifest (`deploy/loadtest/users.json`) holds plaintext PINs and picker
 * tokens by design — k6 signs in through `POST /api/auth/kid`; the rig runs with
 * `NODE_ENV=production`, so the picker cookie is `__Host-cs-device`. The
 * manifest is gitignored. Raw tokens and PINs are never printed to stdout.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import {
  addDaysUtc,
  hashPin,
  householdDataStatements,
  noonUtcOf,
  PIN_ITERATIONS,
  pinFor,
  slugify,
  todayIn,
  utcMidnightOf,
} from "./lib/seedShared.mjs";
import dotenv from "dotenv";

// Read `.env.local` the way the app and `seed.mjs` do, without writing it into
// `process.env` so an explicit shell value always wins.
const fileEnv = dotenv.config({ path: ".env.local", processEnv: {}, quiet: true }).parsed ?? {};
const env = (key) => process.env[key] ?? fileEnv[key];

const databaseUrl = env("DATABASE_URL");

if (process.env.PGLITE_PATH || env("PGLITE_PATH")) {
  console.error(
    "[loadseed] Refusing to run with PGLITE_PATH set.\n" +
      "           The pressure rig proves real Postgres concurrency; PGlite is a\n" +
      "           single serialised connection and cannot. Unset PGLITE_PATH.",
  );
  process.exit(1);
}
if (!databaseUrl) {
  console.error(
    "[loadseed] No DATABASE_URL.\n" +
      "           This seeder requires a real Postgres (not PGlite). Start one, apply\n" +
      "           migrations (node scripts/migrate.mjs), then set DATABASE_URL.",
  );
  process.exit(1);
}

// ─── CLI ─────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const options = {
    households: 1000,
    membersMin: 3,
    membersMax: 5,
    out: "deploy/loadtest/users.json",
    timing: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      i += 1;
      return value;
    };
    if (arg === "--households") options.households = Number(next());
    else if (arg === "--members-min") options.membersMin = Number(next());
    else if (arg === "--members-max") options.membersMax = Number(next());
    else if (arg === "--out") options.out = next();
    else if (arg === "--timing") options.timing = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/loadseed.mjs [--households N] [--members-min N]\n" +
          "                                 [--members-max N] [--out PATH] [--timing]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!Number.isInteger(options.households) || options.households < 1) {
    throw new Error("--households must be a positive integer");
  }
  if (
    !Number.isInteger(options.membersMin) ||
    !Number.isInteger(options.membersMax) ||
    options.membersMin < 1 ||
    options.membersMax < options.membersMin
  ) {
    throw new Error("--members-min/--members-max must be integers with min <= max");
  }
  return options;
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`[loadseed] ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}

// ─── Deterministic data ──────────────────────────────────────────────

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

// A finite name pool keeps the number of distinct PIN values (and therefore
// PBKDF2 calls) small. Names repeat across households, as real names would.
const NAME_POOL = [
  "Avery", "Blake", "Casey", "Drew", "Emery", "Finley", "Gray", "Harper",
  "Indigo", "Jules", "Kai", "Lane", "Marlow", "Noor", "Oakley", "Page",
  "Quinn", "Reese", "Sage", "Tate", "Uma", "Vale", "Wren", "Yara",
  "Zane", "Arlo", "Bea", "Cleo", "Dane", "Eden", "Fern", "Gale",
  "Hugo", "Iris", "Jade", "Kit",
];

const TASK_POOL = [
  "Set the table", "Clear the dishes", "Take out the trash", "Walk the dog",
  "Feed the cat", "Tidy the living room", "Water the plants", "Make your bed",
  "Load the dishwasher", "Sweep the floor", "Pack your lunch", "Clean your room",
];

const TIMEZONES = [
  "America/New_York",
  "America/Los_Angeles",
  "America/Chicago",
  "Europe/London",
];

const DOMAINS = ["loadtest.example", "load.example", "stress.example"];

const nowIso = () => new Date().toISOString();

// ─── Batched inserts ─────────────────────────────────────────────────

// Postgres allows 65535 bind parameters per statement; keep a margin.
const MAX_BIND_PARAMS = 60_000;

async function insertBatched(client, table, columns, rows) {
  if (rows.length === 0) return;
  const columnCount = columns.length;
  const perStatement = Math.max(1, Math.floor(MAX_BIND_PARAMS / columnCount));
  for (let start = 0; start < rows.length; start += perStatement) {
    const chunk = rows.slice(start, start + perStatement);
    const tuples = [];
    const params = [];
    let index = 1;
    for (const row of chunk) {
      const placeholders = [];
      for (let column = 0; column < columnCount; column += 1) {
        placeholders.push(`$${index}`);
        params.push(row[column]);
        index += 1;
      }
      tuples.push(`(${placeholders.join(", ")})`);
    }
    await client.query(
      `insert into ${table} (${columns.join(", ")}) values ${tuples.join(", ")}`,
      params,
    );
  }
}

// ─── Deletion ────────────────────────────────────────────────────────

/**
 * Remove only what belongs to `householdId` (`seed-load-<n>`). The child tables
 * mirror `scripts/seed.mjs:410-462`; the identity tables are added because the
 * load rig owns its own users and picker sessions.
 */
async function deleteHouseholdData(client, householdId) {
  const statements = [
    // Identity/session tables first: sessions and memberships hold FKs.
    `delete from sessions where household_id = $1`,
    `delete from device_enrollments where household_id = $1`,
    `delete from household_links where household_id = $1 or linked_household_id = $1`,
    `delete from auth_identities
       where user_id in (select user_id from memberships where household_id = $1)`,
    // Everything `seed.mjs` deletes for a household.
    ...householdDataStatements(),
    // Users last; deleting them cascades the memberships.
    `delete from users where id in (select user_id from memberships where household_id = $1)`,
    `delete from households where id = $1`,
  ];

  for (const sql of statements) await client.query(sql, [householdId]);
}

/**
 * Wipe every `seed-load-%` household before building the requested count.
 *
 * Deleting only ids `< N` would leave a larger previous seed's high-index
 * households and children in place, so counts would silently exceed N.
 */
async function deleteAllSeedLoadHouseholds(client) {
  const { rows } = await client.query(
    "select id from households where id like 'seed-load-%' order by id",
  );
  for (const row of rows) await deleteHouseholdData(client, row.id);
  return rows.length;
}

// ─── Household build ─────────────────────────────────────────────────

function buildHousehold(index) {
  const householdId = `seed-load-${index}`;
  const timezone = TIMEZONES[index % TIMEZONES.length];
  const domain = DOMAINS[index % DOMAINS.length];
  const localDay = todayIn(timezone);
  const startDate = utcMidnightOf(localDay);
  const createdAt = nowIso();

  const memberCount =
    options.membersMin + (index % (options.membersMax - options.membersMin + 1));
  const members = [];
  for (let i = 0; i < memberCount; i += 1) {
    const name = NAME_POOL[(index * 5 + i) % NAME_POOL.length];
    // 1 leader/parent, everyone else a child (PIN member).
    const role = i === 0 ? "parent" : "child";
    const age =
      role === "parent"
        ? 34 + ((index + i) % 15)
        : [7, 9, 11, 12, 13, 15, 16, 17][(index + i) % 8];
    const userId = `${householdId}-u${i}`;
    const email = age >= 13 ? `load${index}-m${i}@${domain}` : null;
    const pin = pinFor(name);
    members.push({ userId, name, role, age, email, pin, membershipId: `${householdId}-mem${i}` });
  }

  const taskCount = 5 + (index % 4); // 5..8
  const tasks = [];
  for (let i = 0; i < taskCount; i += 1) {
    const name = TASK_POOL[(index + i) % TASK_POOL.length];
    tasks.push({
      id: `${householdId}-task-${slugify(name)}-${i}`,
      name,
      points: 3 + ((index + i * 2) % 13), // 3..15
      verifyRequired: i % 3 === 2,
    });
  }
  // Task names are what the slate editor shows; keep them unique per household.
  const taskNames = tasks.map((task, i) =>
    tasks.filter((other, j) => j < i && other.name === task.name).length > 0
      ? `${task.name} ${i}`
      : task.name,
  );
  tasks.forEach((task, i) => {
    task.name = taskNames[i];
    task.id = `${householdId}-task-${slugify(task.name)}`;
  });

  const slateCount = 2 + (index % 2); // 2..3
  const slates = [];
  for (let s = 0; s < slateCount; s += 1) {
    const isAll = slateCount === 3 && s === 2;
    const frequency = s === 1 ? "weekly" : "daily";
    const mode = isAll ? "all" : "rotate";
    const slateId = `${householdId}-slate-${s}`;
    // Every slate draws 2..4 tasks, rotating the task pool so slates differ.
    const selected = [];
    const take = 2 + ((index + s) % 3);
    for (let t = 0; t < Math.min(take, tasks.length); t += 1) {
      selected.push(tasks[(s * 2 + t) % tasks.length]);
    }
    // De-duplicate by task id while preserving order.
    const seen = new Set();
    const slateTasks = [];
    for (const task of selected) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      slateTasks.push({
        ...task,
        slateTaskId: `stask-${slateId}-${task.id}`,
        order: slateTasks.length,
      });
    }
    slates.push({
      id: slateId,
      name: isAll ? "Everyone's own" : s === 1 ? "Twice a week" : "Today's chores",
      frequency,
      schedule:
        s === 1
          ? { type: "weekly", daysOfWeek: [2, 5], interval: 1 }
          : null,
      mode,
      slateTasks,
    });
  }

  return { householdId, timezone, domain, localDay, startDate, createdAt, members, tasks, slates };
}

async function seedHousehold(client, index, pinCache, timing) {
  const household = buildHousehold(index);
  const { householdId, timezone, localDay, startDate, createdAt, members, tasks, slates } = household;

  // ── delete (idempotent rebuild) ──
  const tDelete = performance.now();
  await deleteHouseholdData(client, householdId);
  timing.delete += performance.now() - tDelete;

  // ── core rows ──
  const tCore = performance.now();
  await insertBatched(
    client,
    "households",
    ["id", "name", "slug", "timezone", "week_start_day", "teams_enabled", "created_at", "updated_at"],
    [[householdId, `Load household ${index}`, householdId, timezone, index % 7, false, createdAt, createdAt]],
  );
  await insertBatched(client, "household_points_settings", ["household_id"], [[householdId]]);

  await insertBatched(
    client,
    "users",
    ["id", "email", "name", "birth_year", "pin_hash", "pin_set_at", "created_at", "updated_at"],
    members.map((member) => {
      const hash = pinCache.get(member.pin.join(":"));
      return [
        member.userId,
        member.email,
        member.name,
        new Date().getUTCFullYear() - member.age,
        hash,
        createdAt,
        createdAt,
        createdAt,
      ];
    }),
  );

  const authRows = members
    .filter((member) => member.email)
    .map((member) => [
      `${householdId}-ident-${member.userId}`,
      member.userId,
      "supabase",
      `load-${householdId}-${member.userId}`,
      member.email,
    ]);
  await insertBatched(
    client,
    "auth_identities",
    ["id", "user_id", "provider", "provider_uid", "email"],
    authRows,
  );

  // Opening balance past the season window; points_total mirrors the ledger sum.
  const openingInstant = noonUtcOf(addDaysUtc(localDay, -15));
  const openingPoints = members.map((member, i) => (member.role === "parent" ? 60 : 40) + i * 5 + (index % 20));
  await insertBatched(
    client,
    "memberships",
    ["id", "household_id", "user_id", "role", "points_total", "joined_at"],
    members.map((member, i) => [
      member.membershipId,
      householdId,
      member.userId,
      member.role,
      openingPoints[i],
      createdAt,
    ]),
  );
  await insertBatched(
    client,
    "points_ledger",
    ["id", "household_id", "user_id", "kind", "points", "cycle", "source", "note", "created_at"],
    members.map((member, i) => [
      `pl-load-${householdId}-${member.userId}-open`,
      householdId,
      member.userId,
      "adjustment",
      openingPoints[i],
      0,
      "loadseed",
      "Loadtest: opening balance so the ledger matches points_total",
      openingInstant,
    ]),
  );
  timing.core += performance.now() - tCore;

  // ── tasks + slates + rotations ──
  const tSlates = performance.now();
  await insertBatched(
    client,
    "tasks",
    [
      "id", "household_id", "name", "description", "points", "archtype",
      "is_active", "verify_required", "created_at", "updated_at",
    ],
    tasks.map((task) => [
      task.id, householdId, task.name, null, task.points, "job", 1,
      task.verifyRequired ? 1 : 0, createdAt, createdAt,
    ]),
  );

  const slateRows = [];
  const slateTaskRows = [];
  const rotationRows = [];
  for (const slate of slates) {
    slateRows.push([
      slate.id,
      householdId,
      slate.name,
      null,
      slate.frequency,
      1,
      slate.schedule ? JSON.stringify(slate.schedule) : null,
      slate.mode,
      1,
      createdAt,
      createdAt,
    ]);
    for (const task of slate.slateTasks) {
      slateTaskRows.push([task.slateTaskId, slate.id, task.id, null, task.order]);
    }
    // A rotation over every member, so the cast is always valid.
    members.forEach((member, order) => {
      rotationRows.push([`${householdId}-rot-${slate.id}-${member.userId}`, slate.id, member.userId, order, 1, 1]);
    });
  }
  await insertBatched(
    client,
    "slates",
    [
      "id", "household_id", "name", "description", "frequency", "interval",
      "schedule", "assignment_mode", "is_active", "created_at", "updated_at",
    ],
    slateRows,
  );
  await insertBatched(
    client,
    "slate_tasks",
    ["id", "slate_id", "task_id", "points_override", '"order"'],
    slateTaskRows,
  );
  await insertBatched(
    client,
    "rotations",
    ["id", "slate_id", "user_id", '"order"', "holds_for", "is_active"],
    rotationRows,
  );
  timing.slates += performance.now() - tSlates;

  // ── today's lists, list_tasks, jobs, history ──
  const tJobs = performance.now();
  const listRows = [];
  const listTaskRows = [];
  const jobRows = [];
  const historyRows = [];
  let jobCount = 0;

  for (const [slateIndex, slate] of slates.entries()) {
    const listId = `${householdId}-list-${slateIndex}`;
    listRows.push([
      listId,
      slate.id,
      householdId,
      `List - ${localDay}`,
      startDate,
      null,
      "day",
      "active",
      createdAt,
    ]);
    for (const [taskIndex, task] of slate.slateTasks.entries()) {
      const listTaskId = `${listId}-lt-${taskIndex}`;
      listTaskRows.push([listTaskId, listId, task.slateTaskId, null]);

      const assigned = members[(taskIndex + slateIndex) % members.length];
      // A spread of statuses so the dashboard, board, completions and leader
      // views all have real work: mostly open, one in progress, one done.
      let status = "todo";
      if (taskIndex === slate.slateTasks.length - 1 && taskIndex > 1) status = "done";
      else if (taskIndex === 1) status = "doing";

      const jobId = `${householdId}-job-${slateIndex}-${taskIndex}`;
      jobRows.push([
        jobId,
        listId,
        task.slateTaskId,
        assigned.userId,
        null,
        task.name,
        null,
        task.points,
        task.points,
        0,
        0,
        0,
        status,
        task.verifyRequired ? 1 : 0,
        startDate,
        status === "done" ? createdAt : null,
        assigned.userId,
        createdAt,
        createdAt,
      ]);
      jobCount += 1;

      if (status === "done") {
        historyRows.push([
          `${householdId}-jh-${slateIndex}-${taskIndex}`,
          jobId,
          "completed",
          null,
          assigned.userId,
          createdAt,
        ]);
      }
    }
  }

  await insertBatched(
    client,
    "lists",
    ["id", "slate_id", "household_id", "name", "start_date", "end_date", "period", "status", "created_at"],
    listRows,
  );
  await insertBatched(
    client,
    "list_tasks",
    ["id", "list_id", "slate_task_id", "points_override"],
    listTaskRows,
  );
  await insertBatched(
    client,
    "jobs",
    [
      "id", "list_id", "slate_task_id", "assigned_to", "assigned_by", "name",
      "description", "points", "points_base", "points_adjustment",
      "points_bonus_pct", "completion_cycle", "status", "verify_required",
      "due_date", "completed_at", "generation_slot", "created_at", "updated_at",
    ],
    jobRows,
  );
  await insertBatched(
    client,
    "job_history",
    ["id", "job_id", "action", "details", "user_id", "created_at"],
    historyRows,
  );
  timing.jobs += performance.now() - tJobs;

  // ── picker session (the rig's entry point into /api/auth/kid) ──
  const tSessions = performance.now();
  const pickerToken = randomBytes(32).toString("base64url");
  const now = Date.now();
  await insertBatched(
    client,
    "sessions",
    [
      "id", "kind", "membership_id", "household_id", "mode", "token_hash",
      "device_label", "created_at", "last_seen_at", "expires_at",
    ],
    [[
      `sess-load-${index}`,
      "picker",
      null,
      householdId,
      "own",
      hashToken(pickerToken),
      "loadtest",
      new Date(now).toISOString(),
      new Date(now).toISOString(),
      new Date(now + 180 * 24 * 60 * 60 * 1000).toISOString(),
    ]],
  );
  timing.sessions += performance.now() - tSessions;

  return {
    householdId,
    timezone,
    pickerToken,
    members: members.map((member) => ({
      userId: member.userId,
      name: member.name,
      role: member.role,
      pin: member.pin,
    })),
    jobCount,
  };
}

// ─── Run ─────────────────────────────────────────────────────────────

async function main() {
  const mod = await import("pg");
  const pg = mod.default ?? mod;
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  const label = databaseUrl.replace(/\/\/[^@/]*@/, "//***@");

  const started = performance.now();
  const timing = { delete: 0, core: 0, slates: 0, jobs: 0, sessions: 0 };

  try {
    console.log(`[loadseed] ${label}`);
    const { rows } = await client.query(
      "select 1 from information_schema.tables where table_name = 'households'",
    );
    if (rows.length === 0) {
      throw new Error("schema is missing: run `node scripts/migrate.mjs` first");
    }

    // A fresh seed means every `seed-load-*` household, not just ids < N.
    const tWipe = performance.now();
    await client.query("begin");
    let staleHouseholds;
    try {
      staleHouseholds = await deleteAllSeedLoadHouseholds(client);
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw err;
    }
    timing.delete += performance.now() - tWipe;
    if (staleHouseholds > 0) {
      console.log(`[loadseed] wiped ${staleHouseholds} existing seed-load households`);
    }

    // Hash one PIN per distinct value and reuse. Report the cost honestly.
    const pinCache = new Map();
    const pinStart = performance.now();
    for (let index = 0; index < options.households; index += 1) {
      const household = buildHousehold(index);
      for (const member of household.members) {
        const key = member.pin.join(":");
        if (!pinCache.has(key)) pinCache.set(key, hashPin(member.pin));
      }
    }
    const pinDuration = performance.now() - pinStart;
    console.log(
      `[loadseed] hashed ${pinCache.size} distinct PINs in ${(pinDuration / 1000).toFixed(2)}s ` +
        `(${PIN_ITERATIONS.toLocaleString("en-US")} PBKDF2 iterations each)`,
    );

    const manifest = {
      generatedAt: new Date().toISOString(),
      cookieNames: { picker: "__Host-cs-device", kid: "__Host-cs-kid" },
      households: [],
    };
    let memberTotal = 0;
    let jobTotal = 0;
    let sessionTotal = 0;

    for (let index = 0; index < options.households; index += 1) {
      await client.query("begin");
      try {
        const seeded = await seedHousehold(client, index, pinCache, timing);
        await client.query("commit");
        manifest.households.push({
          householdId: seeded.householdId,
          timezone: seeded.timezone,
          pickerToken: seeded.pickerToken,
          members: seeded.members,
        });
        memberTotal += seeded.members.length;
        jobTotal += seeded.jobCount;
        sessionTotal += 1;
      } catch (err) {
        await client.query("rollback");
        throw err;
      }
      if (options.households >= 100 && (index + 1) % 100 === 0) {
        console.log(`[loadseed] ${index + 1}/${options.households} households`);
      }
    }

    const outPath = path.resolve(process.cwd(), options.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const elapsed = (performance.now() - started) / 1000;
    console.log("");
    console.log(`[loadseed] done in ${elapsed.toFixed(2)}s`);
    console.log(
      `[loadseed] ${manifest.households.length} households, ${memberTotal} members, ` +
        `${jobTotal} jobs, ${sessionTotal} picker sessions`,
    );
    console.log(`[loadseed] manifest: ${outPath}`);
    if (options.timing) {
      const seconds = (ms) => `${(ms / 1000).toFixed(2)}s`;
      console.log(
        `[loadseed] timing: delete ${seconds(timing.delete)}, core ${seconds(timing.core)}, ` +
          `slates ${seconds(timing.slates)}, jobs ${seconds(timing.jobs)}, ` +
          `sessions ${seconds(timing.sessions)}`,
      );
    }
    console.log(
      `[loadseed] rate: ${(manifest.households.length / elapsed).toFixed(1)} households/s, ` +
        `${(memberTotal / elapsed).toFixed(0)} members/s`,
    );
  } finally {
    client.release();
    await pool.end();
  }
}

try {
  await main();
} catch (err) {
  console.error("[loadseed] failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
