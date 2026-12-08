/**
 * Shared k6 helpers for the Choretle pressure rig (plan §6 / O10–O14).
 *
 * Every scenario is BASE_URL-parameterized so the same scripts can later be
 * pointed at a cloud target. The only local input is the manifest written by
 * `scripts/loadseed.mjs` (plaintext PINs + picker tokens, gitignored).
 *
 * Sign-in is real: a picker cookie earns a kid session via `POST /api/auth/kid`
 * and every subsequent request carries that session's cookie jar. No Supabase,
 * no AUTH_MODE=dev — the rig exercises exactly what a family tablet does.
 */
import http from "k6/http";
import { fail, sleep } from "k6";
import exec from "k6/execution";
import { Counter } from "k6/metrics";

// ─── Configuration ──────────────────────────────────────────────────

export const BASE_URL = (__ENV.BASE_URL || "http://localhost:3100").replace(/\/$/, "");
export const MANIFEST_PATH = __ENV.MANIFEST_PATH || "users.json";
export const SCHEDULER_TOKEN = __ENV.SCHEDULER_TOKEN || "loadtest-scheduler-token";

// `open()` is only allowed in the init context; importing this module is init.
export const manifest = JSON.parse(open(MANIFEST_PATH));

if (!manifest || !Array.isArray(manifest.households) || manifest.households.length === 0) {
  throw new Error(`loadtest manifest ${MANIFEST_PATH} has no households. Run scripts/loadseed.mjs first.`);
}

const COOKIES = {
  picker: "__Host-cs-device",
  kid: "__Host-cs-kid",
  // A parent who signs in with a PIN gets a `tablet_adult` session, not a kid
  // one (same restricted rights, see api/auth/kid). The seeder makes member 0
  // the parent, so accepting only the kid cookie aborted one in every
  // `members.length` VUs. Accept whichever session the server issued.
  tablet: "__Host-cs-tablet",
  ...(manifest.cookieNames || {}),
};

// ─── Metrics ────────────────────────────────────────────────────────

/** Any 5xx response. The PASS criteria require exactly zero. */
export const SERVER_ERRORS = new Counter("choretle_server_errors");

// ─── Thresholds (plan §6) ───────────────────────────────────────────

/**
 * The shared hard floor. `http_req_failed` counts every response >= 400, so
 * expected 4xx paths must never be used as load (the scenarios only ask for
 * work the seeded member can actually do).
 */
export const HARD_THRESHOLDS = {
  http_req_failed: ["rate<0.001"],
  choretle_server_errors: ["count==0"],
};

/** Baseline is the calibration run: record the floor, do not tune it yet. */
export const BASELINE_THRESHOLDS = {
  ...HARD_THRESHOLDS,
  http_req_duration: ["p(95)<300", "p(99)<1000"],
};

/** The milestone wall: 50 rps sustained mixed traffic. */
export const MILESTONE_THRESHOLDS = {
  ...HARD_THRESHOLDS,
  http_req_duration: ["p(95)<500", "p(99)<1500"],
};

/** Burst/spike keep the error/5xx floor; latency is reported, not asserted. */
export const LOAD_THRESHOLDS = { ...HARD_THRESHOLDS };

/** Soak adds the flat-memory proxy: the sampler's checks must all pass. */
export const SOAK_THRESHOLDS = {
  ...HARD_THRESHOLDS,
  checks: ["rate>0.99"],
};

// ─── Per-VU state ───────────────────────────────────────────────────

const states = new Map();

function vuId() {
  // `idInTest` is stable per VU across scenarios; __VU is the fallback.
  return (exec.vu && exec.vu.idInTest) || __VU || 1;
}

export function stateForVU() {
  const id = vuId();
  let state = states.get(id);
  if (!state) {
    const identity = pickIdentity(id);
    state = {
      id,
      household: identity.household,
      member: identity.member,
      signedIn: false,
      signedInAt: 0,
      lastChurnAt: 0,
      jobs: [],
      jobsLoaded: false,
      doneJobs: {},
      cursor: 0,
    };
    states.set(id, state);
  }
  return state;
}

/**
 * Stable identity per VU. With <= 1000 VUs every VU gets a distinct household;
 * beyond that VUs share a household and rotate through its members.
 */
function pickIdentity(id) {
  const households = manifest.households;
  const household = households[(id - 1) % households.length];
  const members = household.members;
  const member = members[(id - 1) % members.length];
  return { household, member };
}

// ─── Cookies ────────────────────────────────────────────────────────

/**
 * `__Host-` cookies are only accepted by browsers over HTTPS/localhost, and the
 * app sets `Secure` in production. k6's automatic jar would therefore drop the
 * response cookie on an HTTP internal network name, so the rig sets cookies by
 * hand (`jar.set` cookies carry no Secure attribute). This is a load client,
 * not a browser: it must be able to talk to `http://app:3000` inside compose.
 */
function setCookie(name, value) {
  http.cookieJar().set(BASE_URL, name, value);
}

// ─── Auth ───────────────────────────────────────────────────────────

/**
 * POST /api/auth/kid with the household's picker cookie.
 *
 * The picker credential is what lets a tablet exchange a PIN; the kid cookie is
 * the resulting session. Successful sign-ins clear the server's
 * `pin:<userId>` attempt bucket, which is why the churn below never trips the
 * 5-failures/15-minute lock (rate-limit.ts).
 */
export function signIn(state) {
  setCookie(COOKIES.picker, state.household.pickerToken);

  const res = http.post(
    `${BASE_URL}/api/auth/kid`,
    JSON.stringify({ userId: state.member.userId, pin: state.member.pin }),
    {
      headers: { "Content-Type": "application/json" },
      tags: { name: "POST /api/auth/kid" },
    },
  );

  if (res.status >= 500) SERVER_ERRORS.add(1, { route: "POST /api/auth/kid" });
  if (res.status !== 200) {
    return false;
  }

  const cookies = res.cookies || {};
  const kid = cookies[COOKIES.kid];
  const tablet = cookies[COOKIES.tablet];
  const name = kid && kid.length ? COOKIES.kid : tablet && tablet.length ? COOKIES.tablet : null;
  const token = kid && kid.length ? kid[0].value : tablet && tablet.length ? tablet[0].value : null;
  if (!token || !name) {
    return false;
  }

  setCookie(name, token);
  state.sessionCookieName = name;
  state.sessionToken = token;
  state.signedIn = true;
  state.signedInAt = Date.now();
  state.doneJobs = {};
  state.cursor = 0;
  refreshJobs(state);
  return true;
}

/** Sign in once per VU, aborting the iteration loudly if the rig is mis-seeded. */
export function ensureSignedIn(state) {
  if (state.signedIn) return;
  if (!signIn(state)) {
    fail(
      `sign-in failed for ${state.member.userId} (household ${state.household.householdId}). ` +
        "Check that this manifest was seeded into the DATABASE_URL the app uses.",
    );
  }
}

/**
 * Re-sign-in at most once per minute per VU. Each attempt uses the correct PIN,
 * so it clears the limit bucket; a failed attempt would count toward it.
 */
export function signInChurn(state, minIntervalMs = 60_000) {
  const now = Date.now();
  if (now - state.lastChurnAt < minIntervalMs) return false;
  state.lastChurnAt = now;
  return signIn(state);
}

// ─── Tracked requests ──────────────────────────────────────────────

function tracked(method, path, body, params) {
  // The app sets `Secure` on the session cookie, and k6 will not send a secure
  // cookie over the rig's plain-HTTP compose name. A touch response therefore
  // replaces the jar's manual non-secure cookie with the server's secure one,
  // and every later request would be unauthenticated. Send the session token
  // explicitly on each request instead of relying on the jar.
  const state = states.get(vuId());
  let requestParams = params;
  if (state && state.sessionToken) {
    requestParams = {
      ...(params || {}),
      cookies: { ...((params && params.cookies) || {}), [state.sessionCookieName]: state.sessionToken },
    };
  }
  const res = http.request(method, `${BASE_URL}${path}`, body, requestParams);
  if (res.status >= 500) SERVER_ERRORS.add(1, { route: params && params.tags ? params.tags.name : path });
  return res;
}

export function get(path, params = {}) {
  return tracked("GET", path, null, params);
}

export function post(path, body, params = {}) {
  return tracked("POST", path, body, params);
}

// ─── Jobs / completions ────────────────────────────────────────────

function refreshJobs(state) {
  const res = get("/api/jobs", { tags: { name: "GET /api/jobs" } });
  if (res.status === 200) {
    try {
      state.jobs = res.json() || [];
      state.jobsLoaded = true;
    } catch {
      state.jobs = [];
      state.jobsLoaded = false;
    }
  }
  return state.jobs;
}

/**
 * Find work this member may actually complete:
 *   - assigned to them (a restricted PIN session cannot touch another's work),
 *   - still `todo` or `doing`,
 *   - not `verify_required` (only an adult reviewer can close those).
 *
 * The seed provides a finite number of such jobs; when a VU exhausts them the
 * mix falls back to a board read rather than inventing 4xx load. The report
 * records that completions are seeded-work-bound.
 */
function pickCompletionJob(state) {
  if (!state.jobsLoaded) refreshJobs(state);
  const jobs = state.jobs;
  for (let i = 0; i < jobs.length; i += 1) {
    const job = jobs[state.cursor % jobs.length];
    state.cursor += 1;
    if (state.doneJobs[job.id]) continue;
    if (job.assigned_to !== state.member.userId) continue;
    if (job.status !== "todo" && job.status !== "doing") continue;
    if (job.verify_required) continue;
    return job;
  }
  return null;
}

/**
 * Complete one job (todo/doing -> done). Returns true when a completion was
 * attempted, false when the VU has no eligible work left.
 */
export function completeOneJob(state) {
  const job = pickCompletionJob(state);
  if (!job) return false;

  const res = tracked(
    "PUT",
    `/api/jobs/${job.id}`,
    JSON.stringify({ status: "done" }),
    {
      headers: { "Content-Type": "application/json" },
      tags: { name: "PUT /api/jobs/[jobId]" },
    },
  );

  // 200 = paid; 404/409 = the row changed under us (another VU, a tick). Mark
  // it unavailable and fall through to a read, never retry a closed row.
  if (res.status === 200) {
    state.doneJobs[job.id] = true;
  } else if (res.status === 404 || res.status === 409 || res.status === 403) {
    state.doneJobs[job.id] = true;
  }
  return true;
}

// ─── Workload pieces ──────────────────────────────────────────────

export function readBoard() {
  get("/api/jobs", { tags: { name: "GET /api/jobs" } });
}

export function readLeaderboard() {
  get("/api/kiosk/leaderboard", { tags: { name: "GET /api/kiosk/leaderboard" } });
}

export function touchSession() {
  post("/api/auth/touch", null, { tags: { name: "POST /api/auth/touch" } });
}

export function pollBell() {
  get("/api/notifications?limit=5", { tags: { name: "GET /api/notifications" } });
}

// ─── The mixed workload ───────────────────────────────────────────

/**
 * Weights from plan §6. Bell polling is its own 60s-cadence scenario, so it is
 * deliberately not in this distribution.
 */
const MIX = [
  { action: "board", weight: 60 },
  { action: "completion", weight: 15 },
  { action: "leader", weight: 10 },
  { action: "touch", weight: 10 },
  { action: "signin", weight: 5 },
];

const TOTAL_WEIGHT = MIX.reduce((sum, entry) => sum + entry.weight, 0);

function chooseAction() {
  let roll = Math.random() * TOTAL_WEIGHT;
  for (const entry of MIX) {
    roll -= entry.weight;
    if (roll < 0) return entry.action;
  }
  return "board";
}

/**
 * One mixed iteration. Constant-/ramping-arrival-rate executors do the pacing,
 * so this function never sleeps (except the tiny jitter that keeps VUs from
 * marching in lockstep).
 */
export function runMixedIteration() {
  const state = stateForVU();
  ensureSignedIn(state);

  switch (chooseAction()) {
    case "completion":
      // If the seeded work is exhausted, still issue exactly one request: the
      // board read. This keeps the request mix honest.
      if (!completeOneJob(state)) readBoard();
      break;
    case "leader":
      readLeaderboard();
      break;
    case "touch":
      touchSession();
      break;
    case "signin":
      if (!signInChurn(state)) readBoard();
      break;
    default:
      readBoard();
  }

  // A VU in a tight arrival-rate loop becomes unrealistically hot; a few ms of
  // spread avoids every VU bursting at the same instant.
  if (Math.random() < 0.35) sleep(0.05);
}

// ─── Tick storm ───────────────────────────────────────────────────

/**
 * Force a tick against one replica. The compose DNS name `app` round-robins
 * across replicas, which is what makes two instances race the same units.
 * A 1000-household tick can run for minutes, so the timeout is generous.
 */
export function forceTick() {
  return post(
    "/api/internal/tick",
    null,
    {
      headers: { "x-scheduler-token": SCHEDULER_TOKEN },
      timeout: "15m",
      tags: { name: "POST /api/internal/tick" },
    },
  );
}

// ─── Metrics scraping (soak memory proxy) ────────────────────────

export function scrapeMetrics() {
  return get("/api/metrics", { tags: { name: "GET /api/metrics" } });
}

/**
 * Parse `choretle_process_process_resident_memory_bytes` out of the exposition.
 *
 * `collectDefaultMetrics` prepends the configured prefix to its own
 * `process_resident_memory_bytes`, so the series really has `process_process`.
 * Accept the single-`process` spelling too, in case the prefix changes.
 */
export function residentMemoryBytes(body) {
  const match = /^choretle_process_(?:process_)?resident_memory_bytes(?:\{[^}]*\})?\s+([0-9.eE+-]+)$/m.exec(body || "");
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}
