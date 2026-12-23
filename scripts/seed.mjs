#!/usr/bin/env node
/**
 * Demo seed for the household schema.
 *
 *   DATABASE_URL=postgres://... AUTH_MODE=dev npm run seed
 *   PGLITE_PATH=./data/pglite AUTH_MODE=dev npm run seed    # embedded, no container
 *
 * `.env.local` is read like the app reads it, but a value given on the command
 * line always wins; a `PGLITE_PATH=...` on the command line also selects the
 * embedded driver even when `.env.local` carries a `DATABASE_URL`.
 *
 * Idempotent: each demo household is deleted and rebuilt, so re-running is safe
 * and anything you created by hand survives. The rebuild deletes the household's
 * chores too — most of those tables carry no foreign key, so a plain household
 * delete would leave the old slates and jobs behind.
 *
 * What a seeded household gets, so the scheduler has something to do:
 *
 *   - people, with a PIN every time and a dev-mode email for the 13-and-over
 *   - tasks
 *   - three slates: a **daily** slate that pre-builds today's list (so reports,
 *     points and the review queue are not empty), a **Tue/Fri** slate, and an
 *     `all`-mode slate that gives every cast member their own copy
 *   - a rotation for each slate
 *   - sample inbox rows (`job_auto_approved` + `auto_approval_digest`) so the
 *     dev bell and /notifications page are not empty on a fresh seed
 *
 * The Tue/Fri and `all` slates have no list, which is the point: press
 * "Generate now" (or let the scheduler run) and their chores appear. See
 * docs/CHORE_GENERATION.md.
 *
 * Ages drive auth, per the product rule: 13 and over have an email identity,
 * children under 13 are PIN-only and carry no email at all.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  addDaysUtc,
  hashPin,
  householdDataStatements,
  noonUtcOf,
  pinFor,
  slugify,
  todayIn,
  utcMidnightOf,
} from "./lib/seedShared.mjs";
import dotenv from "dotenv";

// Read `.env.local` the way the app and the suite do, but *without* writing it
// into `process.env`: an explicit `PGLITE_PATH=... npm run seed` must win over a
// `DATABASE_URL` sitting in the file, and vice versa. Per-variable precedence is
// the shell first, then the file.
const fileEnv = dotenv.config({ path: ".env.local", processEnv: {}, quiet: true }).parsed ?? {};
const env = (key) => process.env[key] ?? fileEnv[key];

const databaseUrl = env("DATABASE_URL");
const pglitePath = env("PGLITE_PATH");

// A PGLITE_PATH typed on the command line selects the embedded driver, because
// that is the one a human just asked for; otherwise a configured DATABASE_URL
// means Postgres, and no database at all means no seed.
const useEmbedded = Boolean(process.env.PGLITE_PATH) || !databaseUrl;

if (useEmbedded && !pglitePath) {
  console.error(
    "[seed] No database configured.\n" +
      "       Set DATABASE_URL (docker compose up -d postgres) or\n" +
      "       PGLITE_PATH=./data/pglite to seed an embedded Postgres file.",
  );
  process.exit(1);
}
if (env("AUTH_MODE") !== "dev" && !process.argv.includes("--force")) {
  console.error("Refusing to seed outside dev mode. Pass --force if you mean it.");
  process.exit(1);
}

// ─── Demo data ──────────────────────────────────────────────────────
//
// Task names are unique per household; slate task lists reference them by name
// and the seed fails loudly on a typo instead of generating a slate with a task
// set that is quietly smaller than it looks.
//
// `slates[0]` is the "today" slate: it is the one whose list is pre-built, so
// index 0 is load-bearing. The rest are left empty for the scheduler.
//
// `schedule` is the JSON the slate editor writes (see src/lib/schedule.ts);
// `daysOfWeek` is 0 = Sunday. Tuesday is 2, Friday is 5.
const TUE_FRI = { type: "weekly", daysOfWeek: [2, 5], interval: 1 };
const MON_WED_FRI = { type: "weekly", daysOfWeek: [1, 3, 5], interval: 1 };

const HOUSEHOLDS = [
  {
    slug: "brady",
    name: "The Brady Bunch",
    timezone: "America/New_York",
    weekStartDay: 0,
    domain: "brady.bunch",
    people: [
      { name: "Mike Brady", age: 46, role: "parent", points: 120 },
      { name: "Carol Brady", age: 44, role: "parent", points: 90 },
      { name: "Alice Nelson", age: 58, role: "helper", points: 30 },
      { name: "Greg Brady", age: 17, role: "child", points: 210 },
      { name: "Marcia Brady", age: 16, role: "child", points: 260 },
      { name: "Peter Brady", age: 15, role: "child", points: 140 },
      { name: "Jan Brady", age: 14, role: "child", points: 150 },
      { name: "Bobby Brady", age: 12, role: "child", points: 95 },
      { name: "Cindy Brady", age: 11, role: "child", points: 80 },
    ],
    tasks: [
      ["Set the table", 5, false],
      ["Take out the trash", 8, false],
      ["Clear the dishes", 5, false],
      ["Mow the lawn", 15, true],
      ["Walk the dog", 4, false],
      ["Clean your room", 10, true],
    ],
    slates: [
      {
        name: "Today's chores",
        description: "The everyday reset, one person a day.",
        frequency: "daily",
        mode: "rotate",
        cast: ["Greg Brady", "Marcia Brady", "Peter Brady"],
        tasks: ["Set the table", "Clear the dishes", "Mow the lawn"],
      },
      {
        name: "Bins & yard",
        description: "Twice a week, before the truck comes.",
        schedule: TUE_FRI,
        mode: "rotate",
        cast: ["Greg Brady", "Marcia Brady", "Peter Brady", "Jan Brady"],
        tasks: ["Take out the trash"],
      },
      {
        name: "Everyone's own room",
        description: "Each person tidies their own.",
        schedule: MON_WED_FRI,
        mode: "all",
        cast: ["Greg Brady", "Marcia Brady", "Peter Brady", "Jan Brady"],
        tasks: ["Clean your room"],
      },
    ],
  },
  {
    slug: "partridge",
    name: "The Partridge Family",
    timezone: "America/Los_Angeles",
    weekStartDay: 1,
    domain: "partridge.family",
    people: [
      { name: "Shirley Partridge", age: 52, role: "parent", points: 60 },
      { name: "Reuben Kincaid", age: 60, role: "helper", points: 20 },
      { name: "Keith Partridge", age: 17, role: "child", points: 180 },
      { name: "Laurie Partridge", age: 16, role: "child", points: 175 },
      { name: "Danny Partridge", age: 13, role: "child", points: 110 },
      { name: "Tracy Partridge", age: 11, role: "child", points: 70 },
      { name: "Chris Partridge", age: 9, role: "child", points: 65 },
    ],
    tasks: [
      ["Load the dishwasher", 5, false],
      ["Feed the cat", 3, false],
      ["Practice your instrument", 10, false],
      ["Pack your lunch", 4, false],
    ],
    slates: [
      {
        name: "Today's chores",
        description: "Kitchen basics, one person a day.",
        frequency: "daily",
        mode: "rotate",
        cast: ["Keith Partridge", "Laurie Partridge", "Danny Partridge"],
        tasks: ["Load the dishwasher", "Feed the cat"],
      },
      {
        name: "Music practice",
        description: "Twice a week, and the band is watching.",
        schedule: TUE_FRI,
        mode: "rotate",
        cast: ["Keith Partridge", "Laurie Partridge", "Danny Partridge", "Tracy Partridge"],
        tasks: ["Practice your instrument"],
      },
      {
        name: "Everyone's lunch",
        description: "Each person packs their own.",
        schedule: MON_WED_FRI,
        mode: "all",
        cast: ["Keith Partridge", "Laurie Partridge", "Danny Partridge", "Tracy Partridge"],
        tasks: ["Pack your lunch"],
      },
    ],
  },
  {
    slug: "bower",
    name: "The Bower House",
    timezone: "America/New_York",
    weekStartDay: 0,
    domain: "bower.boss",
    people: [
      { name: "Angela Bower", age: 34, role: "parent", points: 75 },
      { name: "Mona Robinson", age: 58, role: "parent", points: 55 },
      { name: "Tony Micelli", age: 37, role: "helper", points: 65 },
      { name: "Samantha Micelli", age: 14, role: "child", points: 130 },
      { name: "Jonathan Bower", age: 7, role: "child", points: 45 },
    ],
    tasks: [
      ["Set the table", 5, false],
      ["Tidy the living room", 6, false],
      ["Water the plants", 4, false],
      ["Put away your toys", 3, false],
    ],
    slates: [
      {
        name: "Today's chores",
        description: "The evening reset.",
        frequency: "daily",
        mode: "rotate",
        cast: ["Samantha Micelli", "Jonathan Bower"],
        tasks: ["Set the table", "Tidy the living room"],
      },
      {
        name: "Plants",
        description: "Twice a week, or they droop.",
        schedule: TUE_FRI,
        mode: "rotate",
        cast: ["Samantha Micelli", "Jonathan Bower"],
        tasks: ["Water the plants"],
      },
      {
        name: "Everyone's own things",
        description: "Each person puts their own away.",
        schedule: MON_WED_FRI,
        mode: "all",
        cast: ["Samantha Micelli", "Jonathan Bower"],
        tasks: ["Put away your toys"],
      },
    ],
  },
  {
    slug: "micelli",
    name: "The Micelli House",
    timezone: "America/New_York",
    weekStartDay: 0,
    domain: "micelli.boss",
    people: [
      { name: "Tony Micelli", age: 37, role: "parent", points: 40 },
      { name: "Samantha Micelli", age: 14, role: "child", points: 85 },
    ],
    tasks: [
      ["Make your bed", 3, false],
      ["Take out the recycling", 5, false],
      ["Tidy your room", 4, false],
    ],
    slates: [
      {
        name: "Today's chores",
        description: "Two people, one household, every day.",
        frequency: "daily",
        mode: "rotate",
        cast: ["Samantha Micelli"],
        tasks: ["Take out the recycling"],
      },
      {
        name: "Bed making",
        description: "Twice a week.",
        schedule: TUE_FRI,
        mode: "rotate",
        cast: ["Samantha Micelli"],
        tasks: ["Make your bed"],
      },
      {
        name: "Everyone's own room",
        description: "Each person tidies their own.",
        schedule: MON_WED_FRI,
        mode: "all",
        cast: ["Samantha Micelli"],
        tasks: ["Tidy your room"],
      },
    ],
  },
  {
    slug: "modern-family",
    name: "The Modern Family",
    timezone: "America/Los_Angeles",
    weekStartDay: 0,
    domain: "modern.family",
    people: [
      { name: "Jay Pritchett", age: 64, role: "parent", points: 110 },
      { name: "Gloria Pritchett", age: 42, role: "parent", points: 80 },
      { name: "Claire Dunphy", age: 40, role: "parent", points: 130 },
      { name: "Phil Dunphy", age: 41, role: "parent", points: 100 },
      { name: "Mitchell Pritchett", age: 37, role: "parent", points: 95 },
      { name: "Cameron Tucker", age: 37, role: "parent", points: 85 },
      { name: "Haley Dunphy", age: 16, role: "child", points: 240 },
      { name: "Alex Dunphy", age: 14, role: "child", points: 270 },
      { name: "Luke Dunphy", age: 12, role: "child", points: 120 },
      { name: "Manny Delgado", age: 12, role: "child", points: 140 },
      { name: "Lily Tucker-Pritchett", age: 4, role: "child", points: 60 },
      { name: "Joe Pritchett", age: 2, role: "child", points: 45 },
    ],
    tasks: [
      ["Set the table", 5, false],
      ["Do the dishes", 6, false],
      ["Take out the trash", 8, false],
      ["Mow the lawn", 15, true],
      ["Walk the dog", 4, false],
      ["Clean your room", 10, true],
    ],
    slates: [
      {
        name: "Today's chores",
        description: "The evening reset, one kid a day.",
        frequency: "daily",
        mode: "rotate",
        cast: ["Haley Dunphy", "Alex Dunphy", "Luke Dunphy", "Manny Delgado"],
        tasks: ["Set the table", "Mow the lawn", "Take out the trash"],
      },
      {
        name: "Bins & yard",
        description: "Twice a week, before the truck comes.",
        schedule: TUE_FRI,
        mode: "rotate",
        cast: ["Haley Dunphy", "Alex Dunphy", "Luke Dunphy", "Manny Delgado"],
        tasks: ["Take out the trash"],
      },
      {
        name: "Everyone's own room",
        description: "Each kid tidies their own.",
        schedule: MON_WED_FRI,
        mode: "all",
        cast: ["Haley Dunphy", "Alex Dunphy", "Luke Dunphy", "Manny Delgado"],
        tasks: ["Clean your room"],
      },
    ],
  },
];

// ─── Database ───────────────────────────────────────────────────────

/**
 * One query shape over either driver: `pg` for a real Postgres, PGlite when
 * `PGLITE_PATH` is set, so a dev laptop without Docker can still seed. Both
 * return `{ rows }`, which is all this script reads. `exec` is separate because
 * PGlite only runs multi-statement SQL (the migrations) through it.
 */
async function connect() {
  if (!useEmbedded) {
    const mod = await import("pg");
    const pg = mod.default ?? mod;
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
    const client = await pool.connect();
    return {
      // Never print the password half of the URL.
      label: databaseUrl.replace(/\/\/[^@/]*@/, "//***@"),
      query: (sql, params = []) => client.query(sql, params),
      exec: (sql) => client.query(sql),
      close: async () => {
        client.release();
        await pool.end();
      },
    };
  }

  const { PGlite } = await import("@electric-sql/pglite");
  const client = new PGlite(pglitePath);
  await client.waitReady;
  return {
    label: `pglite:${pglitePath}`,
    query: (sql, params = []) => client.query(sql, params),
    exec: (sql) => client.exec(sql),
    close: () => client.close(),
  };
}

/**
 * Apply migrations the way `npm run db:migrate` does — a fresh PGlite file has
 * no tables, and a half-migrated Postgres should fail here rather than three
 * statements later with "relation households does not exist".
 */
async function ensureSchema(db) {
  const dir = path.join(process.cwd(), "db", "migrations");
  const files = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  await db.exec(
    "create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())",
  );

  let applied = 0;
  for (const file of files) {
    const { rows } = await db.query("select 1 from schema_migrations where version = $1", [file]);
    if (rows.length > 0) continue;
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    await db.exec(
      `begin;\n${sql}\ninsert into schema_migrations (version) values ('${file.replace(/'/g, "''")}');\ncommit;`,
    );
    console.log(`[seed] applied migration ${file}`);
    applied += 1;
  }
  if (applied === 0) console.log(`[seed] schema up to date (${files.length} migrations)`);
}

/** Postgres `order by name` in this ASCII-data world, applied in JS (S3). */
function byName(a, b) {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

const now = () => new Date().toISOString();
const newId = (prefix) => `${prefix}-${randomUUID()}`;

function ageToYear(age) {
  return new Date().getUTCFullYear() - age;
}

// ─── Seeding ────────────────────────────────────────────────────────

let q;

/**
 * Remove everything the last run left behind for this household.
 *
 * Only `memberships`, `household_links`, `sessions` and `auth_identities` carry
 * foreign keys; `slates`, `lists`, `jobs`, `tasks` and their joins do not, so
 * deleting the `households` row alone would leave the previous run's chores in
 * place and the demo would show two of everything.
 */
async function deleteHouseholdData(householdId) {
  const statements = householdDataStatements();

  for (const sql of statements) await q(sql, [householdId]);
}

/**
 * One slate and its cast. Task ids and slate-task ids are deterministic
 * (`stask-<slate>-<task>`, the shape the API writes), so a demo bug is
 * reproducible across re-seeds and reconcile/retirement key on the same ids a
 * real household would have.
 */
async function seedSlate(config, slateConfig, householdId, tasksByName, peopleByName) {
  const slateId = `seed-${config.slug}-slate-${slugify(slateConfig.name)}`;

  await q(
    `insert into slates (id, household_id, name, description, frequency, interval, schedule,
                         assignment_mode, is_active, created_at, updated_at)
     values ($1, $2, $3, $4, $5, 1, $6, $7, 1, $8, $8)`,
    [
      slateId,
      householdId,
      slateConfig.name,
      slateConfig.description ?? null,
      slateConfig.frequency ?? "weekly",
      slateConfig.schedule ? JSON.stringify(slateConfig.schedule) : null,
      slateConfig.mode ?? "rotate",
      now(),
    ],
  );

  const slateTasks = [];
  for (const [index, taskName] of slateConfig.tasks.entries()) {
    const task = tasksByName.get(taskName);
    if (!task) {
      throw new Error(
        `slate "${slateConfig.name}" in household "${config.slug}" references unknown task "${taskName}"`,
      );
    }
    const slateTaskId = `stask-${slateId}-${task.taskId}`;
    await q(
      `insert into slate_tasks (id, slate_id, task_id, points_override, "order")
       values ($1, $2, $3, NULL, $4)`,
      [slateTaskId, slateId, task.taskId, index],
    );
    slateTasks.push({ ...task, slateTaskId });
  }

  const cast = slateConfig.cast.map((name) => {
    const person = peopleByName.get(name);
    if (!person) {
      throw new Error(
        `slate "${slateConfig.name}" in household "${config.slug}" references unknown person "${name}"`,
      );
    }
    return person;
  });

  for (const [order, person] of cast.entries()) {
    await q(
      `insert into rotations (id, slate_id, user_id, "order", holds_for, is_active)
       values ($1, $2, $3, $4, 1, 1)`,
      [newId("rot"), slateId, person.userId, order],
    );
  }

  return { slateId, slateTasks, cast, mode: slateConfig.mode ?? "rotate", name: slateConfig.name };
}

/**
 * Pre-build today's list for the first slate, the way generation would.
 *
 * This is what keeps reports, points totals and the review queue non-empty on a
 * fresh database; the other two slates are left list-less on purpose so the
 * scheduler's work is visible (press "Generate now" and they appear).
 */
async function seedTodaysList(householdId, slate, localDay, people) {
  const listId = newId("list");
  const dayInstant = utcMidnightOf(localDay);

  await q(
    `insert into lists (id, slate_id, household_id, name, start_date, end_date, period, status, created_at)
     values ($1, $2, $3, $4, $5, NULL, 'day', 'active', $6)`,
    [listId, slate.slateId, householdId, `List - ${localDay}`, dayInstant, now()],
  );

  // `rotate` gives one owner for the whole list; that owner is also the
  // generation slot, which is what stops the next converge inserting duplicates.
  const owner = slate.mode === "rotate" ? slate.cast[0] : null;
  const jobs = [];
  const reviewer = people.find((person) => person.role === "parent");

  // The first chore is finished, and a verify-required one is waiting on a
  // leader so the review queue is not empty; everything else is still open.
  const reviewIndex = slate.slateTasks.findIndex((task, index) => index > 0 && task.verifyRequired);

  for (const [index, task] of slate.slateTasks.entries()) {
    const slot = slate.mode === "all" ? slate.cast[index % slate.cast.length].userId : owner?.userId;
    const assignedTo = slate.mode === "pool" ? null : slot;
    const status = index === 0 ? "done" : index === reviewIndex ? "under_review" : "todo";
    const jobId = newId("job");

    await q(
      `insert into list_tasks (id, list_id, slate_task_id, points_override) values ($1, $2, $3, NULL)`,
      [newId("ltask"), listId, task.slateTaskId],
    );
    await q(
      `insert into jobs (id, list_id, slate_task_id, assigned_to, assigned_by, name, description,
                         points, points_base, points_adjustment, points_bonus_pct, completion_cycle,
                         status, verify_required, due_date, completed_at, generation_slot,
                         created_at, updated_at)
       values ($1, $2, $3, $4, NULL, $5, NULL, $6, $6, 0, 0, 0,
               $7, $8, $9, $10, $11, $12, $12)`,
      [
        jobId,
        listId,
        task.slateTaskId,
        assignedTo,
        task.name,
        task.points,
        status,
        task.verifyRequired ? 1 : 0,
        dayInstant,
        status === "done" ? now() : null,
        slot ?? "pool",
        now(),
      ],
    );

    // Only states a person actually moved the job into get a history row. A
    // `todo` job with a history row counts as "touched" to reconcile-on-edit,
    // which is not what a freshly generated chore looks like.
    if (status === "done") {
      await q(
        `insert into job_history (id, job_id, action, details, user_id, created_at)
         values ($1, $2, 'completed', NULL, $3, $4)`,
        [newId("jh"), jobId, assignedTo, now()],
      );
      // One approved completion, so the queue's Approved filter has a real row:
      // the decider is a parent, the asker is the assignee.
      if (assignedTo && reviewer) {
        await q(
          `insert into reviews (id, job_id, household_id, kind, status, requested_by, reviewer_id,
                                decision_source, decision_role, decided_at, created_at, updated_at)
           values ($1, $2, $3, 'completion', 'approved', $4, $5, $5, 'leader', $6, $6, $6)`,
          [newId("review"), jobId, householdId, assignedTo, reviewer.userId, now()],
        );
      }
    }
    if (status === "under_review") {
      await q(
        `insert into job_history (id, job_id, action, details, user_id, created_at)
         values ($1, $2, 'submitted', NULL, $3, $4)`,
        [newId("jh"), jobId, assignedTo, now()],
      );
      // A submission is a pending completion review asked by the submitter.
      // `reviewer_id` is the decider and stays NULL until somebody decides.
      await q(
        `insert into reviews (id, job_id, household_id, kind, status, requested_by, reviewer_id,
                              created_at, updated_at)
         values ($1, $2, $3, 'completion', 'pending', $4, NULL, $5, $5)`,
        [newId("review"), jobId, householdId, assignedTo, now()],
      );
    }

    jobs.push({ id: jobId, status, name: task.name, assignedTo, points: task.points });
  }

  // Two takeovers so the queue has a live request and an expired one. A request
  // needs a named owner; `rotate` gives every job the same one, and any other
  // member may ask.
  const todoJobs = jobs.filter((job) => job.status === "todo" && job.assignedTo);
  const takeoverTtl = 24 * 60 * 60 * 1000;
  if (todoJobs.length > 0) {
    const pendingJob = todoJobs[0];
    const requester = people.find((person) => person.userId !== pendingJob.assignedTo);
    if (requester) {
      await q(
        `insert into reviews (id, job_id, household_id, kind, status, requested_by, from_assignee,
                              to_assignee, expires_at, created_at, updated_at)
         values ($1, $2, $3, 'takeover', 'pending', $4, $5, $4, $6, $7, $7)`,
        [
          newId("review"),
          pendingJob.id,
          householdId,
          requester.userId,
          pendingJob.assignedTo,
          new Date(Date.now() + takeoverTtl).toISOString(),
          now(),
        ],
      );

      const expiredJob =
        todoJobs[1] ?? jobs.find((job) => job.status === "under_review" && job.assignedTo);
      if (expiredJob) {
        const expiredRequester = people.find(
          (person) => person.userId !== expiredJob.assignedTo,
        );
        if (expiredRequester) {
          const past = new Date(Date.now() - takeoverTtl).toISOString();
          // The request has to predate its own deadline: the row expired at
          // `past`, so it was asked for one TTL before that. `updated_at` is the
          // decision instant, not the seed instant.
          const requestedAt = new Date(Date.now() - 2 * takeoverTtl).toISOString();
          await q(
            `insert into reviews (id, job_id, household_id, kind, status, requested_by, reviewer_id,
                                  from_assignee, to_assignee, decision_role, decision_source,
                                  expires_at, decided_at, created_at, updated_at)
             values ($1, $2, $3, 'takeover', 'expired', $4, NULL, $5, $4, 'system', NULL,
                     $6, $6, $7, $6)`,
            [
              newId("review"),
              expiredJob.id,
              householdId,
              expiredRequester.userId,
              expiredJob.assignedTo,
              past,
              requestedAt,
            ],
          );
        }
      }
    }
  }

  return { listId, jobs };
}

/**
 * Seed sample inbox rows so a fresh dev bell and /notifications page are not
 * empty (the gap recorded in docs/agents/gaps.md).
 *
 * One `job_auto_approved` for the owner of the finished chore (unread) and one
 * `auto_approval_digest` for each leader (the second leader's row is read, so
 * both states render). Deterministic ids, payloads that pass the registry's
 * validators, and re-runs stay byte-for-byte equal because the household's
 * notification rows are deleted first.
 */
async function seedSampleNotifications(householdId, config, people, jobs) {
  const slug = config.slug;
  const shown = jobs.find((job) => job.status === "done") ?? jobs[0];
  if (!shown) return;
  const localDay = todayIn(config.timezone);
  const leaders = people.filter((person) => person.role === "parent");
  const nowIso = now();

  const approvedEventId = `seed-${slug}-evt-approved`;
  await q(
    `insert into notification_events (id, household_id, type, payload, actor_user_id, dedupe_key, created_at)
     values ($1, $2, 'job_auto_approved', $3::jsonb, NULL, $4, $5)`,
    [
      approvedEventId,
      householdId,
      JSON.stringify({
        jobId: shown.id,
        jobName: shown.name,
        points: shown.points,
        reason: "stale",
      }),
      `seed-approved-${householdId}`,
      nowIso,
    ],
  );
  const recipient = shown.assignedTo ?? leaders[0]?.userId;
  if (recipient) {
    await q(
      `insert into notifications (id, event_id, household_id, recipient_user_id, read_at, created_at)
       values ($1, $2, $3, $4, NULL, $5)`,
      [`seed-${slug}-n-approved`, approvedEventId, householdId, recipient, nowIso],
    );
  }

  const digestEventId = `seed-${slug}-evt-digest`;
  await q(
    `insert into notification_events (id, household_id, type, payload, actor_user_id, dedupe_key, created_at)
     values ($1, $2, 'auto_approval_digest', $3::jsonb, NULL, $4, $5)`,
    [
      digestEventId,
      householdId,
      JSON.stringify({ count: 2, localDate: localDay }),
      `seed-digest-${householdId}`,
      nowIso,
    ],
  );
  for (const [index, leader] of leaders.entries()) {
    await q(
      `insert into notifications (id, event_id, household_id, recipient_user_id, read_at, created_at)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        `seed-${slug}-n-digest-${index}`,
        digestEventId,
        householdId,
        leader.userId,
        index === leaders.length - 1 ? nowIso : null,
        nowIso,
      ],
    );
  }
}

/**
 * Give every demo household one closed season and one open one, chained from
 * the household's local "today" (S2). Season 1's results are frozen from real
 * ledger rows written in its window, so the ceremony and certificate pages have
 * history to render; season 2 is live and empty.
 *
 * Deterministic ids and a full rebuild in `deleteHouseholdData` keep re-runs
 * byte-for-byte equal in row counts.
 */
async function seedFinishedSeason(householdId, config, people) {
  const slug = config.slug;
  const today = todayIn(config.timezone);
  const { rows: settingRows } = await q(
    `select season_length_weeks, unicorn_enabled, coupons_enabled
       from household_points_settings where household_id = $1`,
    [householdId],
  );
  const settings = settingRows[0] ?? {};
  const seasonDays = (settings.season_length_weeks ?? 2) * 7;
  const s1Start = addDaysUtc(today, -seasonDays);
  const s1End = addDaysUtc(today, -1);
  const s2Start = addDaysUtc(s1End, 1);
  const s2End = addDaysUtc(s2Start, seasonDays - 1);
  const s1Id = `ap-seed-${slug}-s1`;
  const s2Id = `ap-seed-${slug}-s2`;

  // `closed_at` is pinned to noon UTC of the end day; the day key, not a local
  // Date parse, is what makes it correct for every demo timezone.
  await q(
    `insert into award_periods (id, household_id, season_index, starts_on, ends_on, closed_at)
     values ($1, $2, 1, $3, $4, $5)`,
    [s1Id, householdId, s1Start, s1End, noonUtcOf(s1End)],
  );
  await q(
    `insert into award_periods (id, household_id, season_index, starts_on, ends_on, closed_at)
     values ($1, $2, 2, $3, $4, NULL)`,
    [s2Id, householdId, s2Start, s2End],
  );

  // Work rows on mid-window days: never the first or last day, so every
  // timezone's [starts_on, ends_on] window contains them.
  const workOffsets = [
    Math.floor(seasonDays / 4),
    Math.floor(seasonDays / 2),
    Math.floor((3 * seasonDays) / 4),
  ];
  const workDays = workOffsets.map((offset) => addDaysUtc(s1Start, offset));
  const pointCycle = [8, 10, 12];

  for (const [personIndex, person] of people.entries()) {
    const rows = 1 + (personIndex % 3);
    for (let n = 0; n < rows; n += 1) {
      const points = pointCycle[n % pointCycle.length];
      await q(
        `insert into points_ledger
           (id, household_id, user_id, job_id, kind, points, cycle, source, note, created_at)
         values ($1, $2, $3, NULL, 'work', $4, 0, 'seed', $5, $6)`,
        [
          `pl-seed-${householdId}-${person.userId}-s1-${n}`,
          householdId,
          person.userId,
          points,
          "Seed: closed-season work",
          noonUtcOf(workDays[n % workDays.length]),
        ],
      );
    }
  }

  // Frozen results are the real ledger sum over season 1's local-day window,
  // exactly what `closeSeason` copies: net from every row (opening adjustment
  // included when it falls inside), task count from `work` rows only.
  const windowStart = `($1::date)::timestamp at time zone $2`;
  const windowEnd = `($3::date)::timestamp at time zone $2`;
  const { rows: totals } = await q(
    `select user_id,
            sum(points)::int as net_points,
            count(*) filter (where kind = 'work')::int as tasks_completed
       from points_ledger
      where household_id = $4
        and created_at >= ${windowStart}
        and created_at <  ${windowEnd}
      group by user_id`,
    [s1Start, config.timezone, s2Start, householdId],
  );
  const totalsByUser = new Map(totals.map((row) => [row.user_id, row]));

  const results = people.map((person) => {
    const total = totalsByUser.get(person.userId);
    return {
      userId: person.userId,
      name: person.name,
      role: person.role,
      netPoints: Number(total?.net_points ?? 0),
      tasksCompleted: Number(total?.tasks_completed ?? 0),
    };
  });

  // S3 order: net descending, then tasks, then display name ascending.
  const ranked = [...results].sort(
    (a, b) =>
      b.netPoints - a.netPoints || b.tasksCompleted - a.tasksCompleted || byName(a, b),
  );

  // Canonical order: participation for everyone, then the podium, then the
  // Unicorn (the parent with the most management points — here, highest net
  // among parents because no management rows are seeded). A person may hold a
  // participation row and a podium/Unicorn row thanks to the
  // (period_id, user_id, award) key.
  const awardRows = [];
  for (const member of ranked) {
    awardRows.push({ ...member, rank: null, award: "participation" });
  }
  const podium = ["champion", "runner_up", "third_place"];
  ranked.slice(0, podium.length).forEach((member, index) => {
    awardRows.push({ ...member, rank: index + 1, award: podium[index] });
  });
  const unicorn = settings.unicorn_enabled
    ? ranked.find((member) => member.role === "parent")
    : undefined;
  if (unicorn) {
    awardRows.push({ ...unicorn, rank: null, award: "unicorn" });
  }

  for (const row of awardRows) {
    await q(
      `insert into award_results
         (id, period_id, household_id, user_id, net_points, tasks_completed, rank, award)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        `ar-seed-${slug}-${row.userId}-${row.award}`,
        s1Id,
        householdId,
        row.userId,
        row.netPoints,
        row.tasksCompleted,
        row.rank,
        row.award,
      ],
    );
  }

  // The Unicorn coupon, when the household's stored settings say coupons are on
  // (the insert above uses the DB defaults, so this is true on a fresh seed).
  if (unicorn && settings.coupons_enabled) {
    await q(
      `insert into coupons (id, household_id, user_id, period_id, kind, label)
       values ($1, $2, $3, $4, 'unicorn_time', '30-minute Unicorn Time')`,
      [`cp-seed-${slug}-unicorn`, householdId, unicorn.userId, s1Id],
    );
  }

  // Keep the lifetime cache equal to the ledger, opening adjustment included.
  await q(
    `update memberships m
        set points_total = coalesce(
          (select sum(l.points) from points_ledger l
            where l.household_id = m.household_id and l.user_id = m.user_id), 0)
      where m.household_id = $1`,
    [householdId],
  );
}

async function seedHousehold(config) {
  const householdId = `seed-${config.slug}`;

  await deleteHouseholdData(householdId);
  await q(`delete from households where id = $1`, [householdId]);
  await q(`delete from users where id like $1`, [`${householdId}-%`]);

  await q(
    `insert into households (id, name, slug, timezone, week_start_day, teams_enabled, created_at, updated_at)
     values ($1, $2, $3, $4, $5, false, $6, $6)`,
    [householdId, config.name, config.slug, config.timezone, config.weekStartDay, now()],
  );

  // Every household has a settings row so the economy behaves like a real one.
  await q(`insert into household_points_settings (household_id) values ($1)`, [householdId]);

  const localDay = todayIn(config.timezone);
  const { rows: settingRows } = await q(
    `select season_length_weeks from household_points_settings where household_id = $1`,
    [householdId],
  );
  const seasonDays = (settingRows[0]?.season_length_weeks ?? 2) * 7;
  // The opening balance is dated the day before season 1 starts: still in the
  // ledger (so points_total stays a ledger sum) but outside both season windows,
  // so live season 2 starts empty.
  const openingInstant = noonUtcOf(addDaysUtc(localDay, -(seasonDays + 1)));

  const people = [];
  for (const person of config.people) {
    const userId = `${householdId}-${slugify(person.name)}`;
    const email = person.age >= 13 ? `${person.name.split(" ")[0].toLowerCase()}@${config.domain}` : null;
    await q(
      `insert into users (id, email, name, birth_year, pin_hash, pin_set_at, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $6, $6)`,
      [userId, email, person.name, ageToYear(person.age), hashPin(pinFor(person.name)), now()],
    );
    if (email) {
      await q(
        `insert into auth_identities (id, user_id, provider, provider_uid, email)
         values ($1, $2, 'supabase', $3, $4)`,
        [newId("ident"), userId, `seed-${userId}`, email],
      );
    }
    await q(
      `insert into memberships (id, household_id, user_id, role, points_total, joined_at)
       values ($1, $2, $3, $4, $5, $6)`,
      [newId("mem"), householdId, userId, person.role, person.points, now()],
    );
    // The ledger must sum to the cached total from the first run. A non-zero
    // configured total is an opening adjustment; zero needs no row.
    if (person.points !== 0) {
      await q(
        `insert into points_ledger
           (id, household_id, user_id, kind, points, cycle, source, note, created_at)
         values ($1, $2, $3, 'adjustment', $4, 0, 'seed', $5, $6)`,
        [
          `pl-seed-open-${householdId}-${userId}`,
          householdId,
          userId,
          person.points,
          "Seed: opening balance so the ledger matches points_total",
          openingInstant,
        ],
      );
    }
    people.push({ ...person, userId, email });
  }

  const peopleByName = new Map(people.map((person) => [person.name, person]));

  const tasksByName = new Map();
  for (const [name, points, verifyRequired] of config.tasks) {
    const taskId = `${householdId}-task-${slugify(name)}`;
    await q(
      `insert into tasks (id, household_id, name, description, points, archtype, is_active, verify_required, created_at, updated_at)
       values ($1, $2, $3, NULL, $4, 'job', 1, $5, $6, $6)`,
      [taskId, householdId, name, points, verifyRequired ? 1 : 0, now()],
    );
    tasksByName.set(name, { taskId, name, points, verifyRequired });
  }

  const slates = [];
  for (const slateConfig of config.slates) {
    slates.push(await seedSlate(config, slateConfig, householdId, tasksByName, peopleByName));
  }

  const { jobs } = await seedTodaysList(householdId, slates[0], localDay, people);
  await seedSampleNotifications(householdId, config, people, jobs);
  await seedFinishedSeason(householdId, config, people);

  return { people, slates, localDay };
}

// ─── Run ────────────────────────────────────────────────────────────

let db;

try {
  db = await connect();
  q = db.query;

  console.log(`[seed] ${db.label}`);
  await ensureSchema(db);

  const seeded = {};
  for (const config of HOUSEHOLDS) {
    seeded[config.slug] = await seedHousehold(config);
    const { people, slates, localDay } = seeded[config.slug];
    console.log(
      `[seed] ${config.name}: ${people.length} people, ${slates.length} slates, today = ${localDay}`,
    );
  }

  // Cross-household reporting demo: a two-sided link between Bower and Micelli.
  const angela = seeded.bower.people.find((person) => person.name === "Angela Bower");
  const tony = seeded.micelli.people.find((person) => person.name === "Tony Micelli");
  await q(`delete from household_links where household_id in ('seed-bower','seed-micelli')`);
  await q(
    `insert into household_links (id, household_id, linked_household_id, requested_by, approved_by, status, created_at, updated_at)
     values ($1, 'seed-bower', 'seed-micelli', $2, $3, 'active', $4, $4)`,
    [newId("link"), angela.userId, tony.userId, now()],
  );
  console.log("[seed] linked Bower <-> Micelli for combined reports");

  console.log("\nSign in with any password (dev mode):");
  for (const config of HOUSEHOLDS) {
    const emails = seeded[config.slug].people.filter((person) => person.email).map((person) => person.email);
    console.log(`  ${config.name}: ${emails.join(", ")}`);
  }
  console.log("\nUnder-13 members sign in from the tablet profile picker with their emoji PIN:");
  for (const config of HOUSEHOLDS) {
    for (const person of seeded[config.slug].people.filter((p) => !p.email)) {
      console.log(`  ${person.name}: ${pinFor(person.name).join(" ")}`);
    }
  }

  console.log("\nEach household has three slates:");
  for (const slate of seeded.brady.slates) {
    const shape =
      slate.mode === "all" ? "everyone gets a copy" : "one person per turn";
    console.log(`  ${slate.name} (${slate.mode}: ${shape})`);
  }
  console.log(
    "\nThe daily slate already has today's list. The Tue/Fri and 'all' slates have none —\n" +
      "press \"Generate now\" on the dashboard, or start the app with SCHEDULER_ENABLED=1\n" +
      "and wait for the next tick, and their chores appear. See docs/CHORE_GENERATION.md.",
  );
} catch (err) {
  // A connection failure lands here too: a stack trace over a refused connection
  // tells the reader nothing that the driver's own message does not.
  console.error("[seed] failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await db?.close();
}
