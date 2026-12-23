/**
 * Pure helpers shared by `scripts/seed.mjs` (demo) and
 * `scripts/loadseed.mjs` (pressure rig).
 *
 * No side effects and no database access: importing this module must be safe
 * from either script, including before it decides which driver to use.
 */
import { randomBytes, pbkdf2Sync } from "node:crypto";

export const PIN_ITERATIONS = 210_000;
export const PIN_DIGEST = "sha256";

export const PIN_EMOJI_IDS = [
  "smile", "grin", "wink", "cool", "starstruck", "party", "heart", "rainbow",
  "star", "sparkle", "sun", "moon", "cloud", "flower", "clover", "tree",
  "cat", "dog", "panda", "fox", "turtle", "butterfly", "whale", "unicorn",
  "apple", "watermelon", "cookie", "pizza", "soccer", "basketball", "bike",
  "kite", "puzzle", "paint", "music", "rocket",
];

/** Same format `src/lib/pin.ts` produces, so the app can verify seeded PINs. */
export function hashPin(ids) {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(ids.join(":"), salt, PIN_ITERATIONS, 32, PIN_DIGEST);
  return `pbkdf2$${PIN_DIGEST}$${PIN_ITERATIONS}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

/** Deterministic PIN so a re-run signs in with the same code. */
export function pinFor(name) {
  let seed = 0;
  for (const ch of name) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  return Array.from({ length: 4 }, (_, i) => PIN_EMOJI_IDS[(seed + i * 7) % PIN_EMOJI_IDS.length]);
}

export function todayIn(timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type) => parts.find((p) => p.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** A list's day is stored as that day's UTC midnight (AGENTS.md). */
export function utcMidnightOf(dayKey) {
  return `${dayKey}T00:00:00.000Z`;
}

/** Shift a `YYYY-MM-DD` key by whole days, independent of the host timezone. */
export function addDaysUtc(dayKey, n) {
  const [year, month, day] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) + n * 86400000).toISOString().slice(0, 10);
}

/** Noon UTC of a day key: inside the day for every demo timezone. */
export function noonUtcOf(dayKey) {
  return `${dayKey}T12:00:00.000Z`;
}

export function slugify(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Delete everything a seed household owns in the tables that carry **no**
 * foreign key to `households`/`users`, in dependency order.
 *
 * Each statement binds `$1` = household id. Both callers prepend their own
 * identity/session statements and append their own `users`/`households`
 * deletes, so the shared part stays a pure statement list.
 */
export function householdDataStatements() {
  const jobScope = "select id from jobs where list_id in (select id from lists where household_id = $1)";
  const listScope = "select id from lists where household_id = $1";
  const slateScope = "select id from slates where household_id = $1";

  return [
    `delete from job_history where job_id in (${jobScope})`,
    `delete from comments where job_id in (${jobScope})`,
    `delete from job_subtasks where job_id in (${jobScope})`,
    `delete from reviews where household_id = $1`,
    // Links before the ledger they point at. Delete both directions: a link's
    // `from_id` is the coverer, but `to_id` is a covered debit, and either end
    // may be the row this household is about to remove.
    `delete from points_ledger_links
       where from_id in (select id from points_ledger where household_id = $1)
          or to_id in (select id from points_ledger where household_id = $1)`,
    `delete from points_ledger where household_id = $1`,
    // Award records have no FKs, so the household delete would leave them
    // behind and a re-run would collide with their unique keys.
    `delete from coupons where household_id = $1`,
    `delete from award_results where household_id = $1`,
    `delete from award_periods where household_id = $1`,
    `delete from assignment_events where household_id = $1`,
    `delete from household_points_settings where household_id = $1`,
    `delete from photos where household_id = $1`,
    `delete from list_tasks where list_id in (${listScope})`,
    `delete from jobs where list_id in (${listScope})`,
    `delete from lists where household_id = $1`,
    `delete from swap_meet where slate_id in (${slateScope})`,
    `delete from rotations where slate_id in (${slateScope})`,
    `delete from slate_tags where slate_id in (${slateScope})`,
    `delete from slate_task_user_adjustments
       where slate_task_id in (select id from slate_tasks where slate_id in (${slateScope}))`,
    `delete from slate_tasks where slate_id in (${slateScope})`,
    `delete from slates where household_id = $1`,
    `delete from task_tags where task_id in (select id from tasks where household_id = $1)`,
    `delete from subtasks where household_id = $1`,
    `delete from tasks where household_id = $1`,
    // Notifications are record tables with no FK to households, like job_history.
    `delete from notifications where household_id = $1`,
    `delete from notification_events where household_id = $1`,
    // The scheduler plans one unit per household per local day. A leftover
    // `done` unit would make the next run report a clean no-op for today.
    `delete from run_units where household_id = $1`,
  ];
}
