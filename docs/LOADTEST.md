# Load-test rig (P5)

The pressure rig for the **1000-household / DAU ≈ 2000** milestone (plan O13).
It runs the production build against real Postgres, scrapes the app's own
Prometheus metrics, sends traces to Jaeger, and drives realistic PIN-signed-in
traffic with k6. It is the first customer of P3/P4.

Everything here is `BASE_URL`-parameterized, so the same scripts can later point
at a cloud target.

> **This host has no Docker daemon.** Every command below is shown with
> `podman`. If you do have a Docker daemon, replace `podman compose` with
> `docker compose` and `podman build` with `docker build`; the files are plain
> Compose.

### This WSL host: make Compose talk to rootless podman

`podman compose` here delegates to Docker Desktop's Windows compose binary,
which cannot reach the rootless podman socket. Start a podman API service and
use the Linux `docker compose` plugin instead:

```bash
mkdir -p /tmp/opencode/podman-sock
podman system service --time=0 unix:///tmp/opencode/podman-sock/podman.sock \
  >/tmp/opencode/podman-service.log 2>&1 &
export DOCKER_HOST=unix:///tmp/opencode/podman-sock/podman.sock
```

Then run `docker compose -f docker-compose.loadtest.yml ...` exactly where the
commands below say `podman compose -f docker-compose.loadtest.yml ...`. This is
the invocation that was validated for P5b.

## What is in the box

| File | Purpose |
|---|---|
| `deploy/loadtest/lib.js` | Manifest loading, per-VU member selection, picker→kid sign-in, cookie jar, job picker for completions, weights, thresholds |
| `deploy/loadtest/baseline.js` | 10 rps mixed for 2 min — calibrates the assert floor |
| `deploy/loadtest/milestone.js` | Ramp to **50 rps** mixed for ~5 min + 20 bell VUs at a 60 s cadence |
| `deploy/loadtest/burst.js` | 100 rps for 5 min |
| `deploy/loadtest/spike.js` | 200 rps for 60 s |
| `deploy/loadtest/soak.js` | 30 min at 25 rps with a flat-memory assertion |
| `deploy/loadtest/tick-storm.js` | 8 concurrent forced ticks across two app replicas |
| `deploy/loadtest/verify-tick-storm.mjs` | The DB-level proof for the storm |
| `scripts/lib/seedShared.mjs` | Pure helpers shared by the demo and load seeders |
| `docker-compose.loadtest.yml` | Postgres, migrate, app, Prometheus, Grafana, Jaeger, k6 |
| `docker-compose.loadtest.scale.yml` | Overlay that drops the app host port so `--scale app=2` can run the tick storm |
| `deploy/loadtest/users.json` | **Gitignored** manifest written by the seeder |

## Host ports

| Service | Host port | Why |
|---|---|---|
| app | **3100** | the existing dev server already owns 3000 |
| postgres | **5433** | so `scripts/loadseed.mjs` can run from the host |
| Prometheus | **9190** | → container 9090 |
| Grafana | **3101** | → container 3000 |
| Jaeger UI | **16686** | |
| Jaeger OTLP | **4318** (HTTP) / 4317 (gRPC) | app exports here |

The app publishes host port 3100 for the normal single-replica runs. A scaled
tick-storm run layers `docker-compose.loadtest.scale.yml` on top, which removes
that binding: k6 and Prometheus reach the replicas through the compose service
name `app` on 3000. Grafana keeps 3101, so the scaled run does not need to stop
it.

`AUTH_MODE` is deliberately absent from the compose file. The app runs exactly
as production: kid PIN sessions resolve against the `sessions` table, so **no
Supabase credentials are needed**.

## Pinned images

| Service | Tag | Note |
|---|---|---|
| Postgres | `postgres:17.12-alpine` | |
| Prometheus | `prom/prometheus:v3.16.0` | |
| Grafana | `grafana/grafana:13.2.7` | |
| Jaeger | `jaegertracing/all-in-one:1.76.0` | OTLP ingest |
| k6 | `grafana/k6:2.4.0` | Docker Hub tag is `2.4.0`; there is no `v2.4.0` tag |

Images are pulled with `podman pull docker.io/...` (fully qualified: podman has
no unqualified-search registries configured here).

## Step-by-step

### 1. Build the production image

```bash
podman build -t localhost/choretle:observability .
```

The root `Dockerfile` runs `npm ci` (honouring `.npmrc`'s `legacy-peer-deps`
for the approved OTel pins) and `npm run build`.

### 2. Start Postgres and migrate

```bash
podman compose -f docker-compose.loadtest.yml up -d postgres
DATABASE_URL=postgres://choretle:choretle@localhost:5433/choretle \
  node scripts/migrate.mjs
```

The compose `migrate` service runs the same command; applying it from the host
once is the most reliable path on this WSL/podman host, and the service remains
in the file for plain Docker.

### 3. Seed 1000 households

The seeder refuses PGlite, writes `deploy/loadtest/users.json`, and is
idempotent for `seed-load-*` households. It is the only thing that writes the
manifest; never commit it.

```bash
DATABASE_URL=postgres://choretle:choretle@localhost:5433/choretle \
  node scripts/loadseed.mjs --households 1000 --timing
```

A full seed takes ~27 s on this host (P5a measured 26.6 s).

### 4. Start the stack

```bash
podman compose -f docker-compose.loadtest.yml up -d
```

Open Grafana at <http://localhost:3101> (admin / `loadtest`, overridable),
Prometheus at <http://localhost:9190>, Jaeger at <http://localhost:16686>.

### 5. Run a scenario

`k6` is behind the `load` Compose profile so `up` does not start it:

```bash
podman compose -f docker-compose.loadtest.yml --profile load run --rm k6 run /scripts/baseline.js
podman compose -f docker-compose.loadtest.yml --profile load run --rm k6 run /scripts/milestone.js
podman compose -f docker-compose.loadtest.yml --profile load run --rm k6 run /scripts/burst.js
podman compose -f docker-compose.loadtest.yml --profile load run --rm k6 run /scripts/spike.js
podman compose -f docker-compose.loadtest.yml --profile load run --rm k6 run /scripts/soak.js
```

From the host, with a published app port, the same scripts run outside Compose:

```bash
BASE_URL=http://localhost:3100 k6 run deploy/loadtest/baseline.js
```

Each VU loads the manifest, selects a member, sets the picker cookie, exchanges
the PIN for a kid session, and then reuses that cookie jar. Bell polls happen on
their own 60 s cadence; `auth/touch` (10%) and periodic re-sign-in keep a shared
session from hitting the 5-minute idle TTL.

### 6. Tick storm (the SKIP LOCKED proof)

This is the one scenario that needs two replicas. It is deliberately **not**
part of the normal mixed runs: a 1000-unit tick is the "load nobody sees in the
request path" (O13).

```bash
podman compose -f docker-compose.loadtest.yml -f docker-compose.loadtest.scale.yml \
  up -d --scale app=2 app prometheus jaeger
podman compose -f docker-compose.loadtest.yml --profile load run --rm k6 run /scripts/tick-storm.js

DATABASE_URL=postgres://choretle:choretle@localhost:5433/choretle \
  node deploy/loadtest/verify-tick-storm.mjs
```

The scale overlay removes the app's host port binding so both replicas can run;
k6 and Prometheus use the compose service name `app`.

The compose DNS name `app` round-robins, so the forced ticks land on both
replicas. k6 only checks that each `POST /api/internal/tick` returned 200; the
verifier asserts from Postgres:

- `sum(scheduler_runs.units_done)` equals the household count;
- `sum(scheduler_runs.units_planned)` equals the household count. `planDay` counts
  the rows it actually `INSERT`ed, and the unique key makes concurrent losers
  insert 0, so an 8-way storm records one run with `units_planned = 1000` and the
  others with 0 — the **sum** is the invariant, not each run;
- every household has exactly one `run_units` row for its current local day;
- no `run_units` row is left `running`;
- no duplicate `(household_id, local_date, slot)`;
- **`sum(scheduler_runs.jobs_created) = 0`**.

That last one is correct, not a missing number: P5a's seeder already wrote
*today's* lists for every slate, and D21 says generation never tops up an
existing list. A tick over a fresh seed must therefore create zero jobs; it can
still retire/auto-approve, and it proves the claim protocol by doing every
household-day exactly once.

Run the verifier against a **fresh seed** (`down -v`, migrate, seed). Every
assertion is for the current database and day, so there is deliberately no
`--since` flag: a second storm on a used database cannot pass, and faking a
window would hide that. `--households N` overrides the expected count.

### 7. Clean up

```bash
podman compose -f docker-compose.loadtest.yml --profile load down -v
```

`-v` discards the Postgres and Grafana volumes; the next run starts clean.

### O14: the demo seed's `pg` branch

`loadseed.mjs` is its own Postgres seeder, so the demo `scripts/seed.mjs`'s real
`pg` path (as opposed to PGlite) is exercised separately. Run once against a
throwaway container:

```bash
podman run -d --rm --name choretle-seedpg-db \
  -e POSTGRES_USER=choretle -e POSTGRES_PASSWORD=choretle -e POSTGRES_DB=choretle \
  -p 55433:5432 docker.io/library/postgres:17.12-alpine
DATABASE_URL=postgres://choretle:choretle@localhost:55433/choretle node scripts/migrate.mjs
DATABASE_URL=postgres://choretle:choretle@localhost:55433/choretle \
  AUTH_MODE=dev node scripts/seed.mjs
```

P5c follow-up result: exit 0. It wrote 4 demo households — Brady (9 people),
Partridge (7), Bower (5), Micelli (2) — i.e. **23 users/memberships**, 12
slates, 17 tasks, 4 lists, 8 jobs and 66 `points_ledger` rows. The seasons/awards
demo path wrote **8 `award_periods`** (2 per household; season 1 closed at
`2026-12-07T12:00:00Z`), **38 `award_results`** and **4 coupons**, and linked
Bower ↔ Micelli. No schema or seeding error. The container was then removed.
The PGlite smoke (`PGLITE_PATH=/tmp/opencode/seed-smoke AUTH_MODE=dev node
scripts/seed.mjs`) still runs, and `loadseed --households 20` after a 1000-seed
leaves exactly 20 `seed-load-*` households and 0 orphan children.

## PASS criteria

Plan §6, first draft. Tune only after a baseline exists. The baseline report is
below.

| Criterion | Asserted by | How to read it |
|---|---|---|
| p95 < 500 ms @ 50 rps | k6 `http_req_duration` (milestone) | client view, includes queueing on the load host |
| p99 < 1.5 s @ 50 rps | k6 `http_req_duration` (milestone) | client view |
| error rate < 0.1% | k6 `http_req_failed` (all scenarios) | any response ≥ 400 counts; scenarios only request work the member can do |
| zero 5xx | k6 `choretle_server_errors == 0` | custom counter on every tracked request |
| flat memory over 30 min | k6 `checks` (soak) + Grafana | RSS ≤ baseline + 128 MiB + 25% after 2 min warm-up |
| 1000-unit tick < 5 min per replica | Prometheus | `choretle_tick_duration_seconds`, one series per replica |
| tick storm: no unit runs twice | `verify-tick-storm.mjs` | DB counts, not k6 |
| pool-wait p95 = 0 | Prometheus | `choretle_db_pool_waiting` / `_idle` / `_total` at scrape time |
| event-loop lag p95 < 100 ms | **not a prom-client default** | prom-client exposes `choretle_process_nodejs_eventloop_lag_{p50,p90,p99,max,mean}_seconds` (gauges, collected every 10 s) and no p95. 2-min baseline @ 10 rps: p90 max **76 ms (under)**, p99 max **454 ms**, max **503 ms (over)**. Measurement only; no threshold tuned. |

### Client view vs server view

- **k6** is the *client* view. It sees request latency including connection
  setup and the load host's own scheduling, plus exactly the request mix it
  sent.
- **Prometheus/Grafana** is the *server* view: per-route latency, pool
  saturation, tick duration, process CPU/RSS. It sees all traffic on the box.
- The two are correlated by wall-clock only; they do not share ids. Use the k6
  run's start/end time to line up the Grafana window.

## Baseline results (P5c)

Measured 2026-12-07 on a fresh 1000-household seed, one app replica except for
the tick storm (two). All values are the actual run output; failing cells are
left as measured, not massaged.

| Metric | Baseline (10 rps) | Milestone (50 rps) | Burst (100 rps) | Spike (200 rps) | Soak (25 rps, 30 min) | Criteria |
|---|---|---|---|---|---|---|
| p50 latency | 10.26 ms | 9.63 ms | 1.10 s | 17.92 s | 11.45 ms | — |
| p90 latency | 24.11 ms | 37.07 ms | 17.18 s | 51.76 s | 29.45 ms | — |
| p95 latency | 60.7 ms | **72.69 ms** | 26.66 s | 55.39 s | 68.83 ms | < 500 ms @ 50 rps (milestone **PASS**) |
| p99 latency | 89.23 ms | **3.59 s** | 46.21 s | 57.71 s | 1.75 s | < 1.5 s @ 50 rps (milestone **FAIL**) |
| error rate | **0.00 %** | **0.01 %** | **0.37 %** | **0.83 %** | **0.00 %** | < 0.1 % (baseline/milestone/soak PASS; burst/spike FAIL) |
| 5xx count | **0** | **2** | 0 | 0 | **0** | 0 (milestone **FAIL**, see notes) |
| actual request rate | 10.6 rps | 38.8 rps | 87.6 rps | 37.9 rps | 26.0 rps | target 10 / 50 / 100 / 200 / 25 |
| dropped iterations | 0 | 45 | 6691 | 10848 | 103 | — |
| tick duration per replica @ 1000 households | app-1 5.47 s avg (2 ticks, 415 units); app-2 5.42 s avg (6 ticks, 585 units), all buckets ≤ 10 s | — | — | — | — (no ticks: `SCHEDULER_ENABLED=0`) | < 5 min **PASS** |
| pool-wait p95 | 0 | 0 | 0 | 0 | 0 (max 133 transient at 25 rps) | 0 **PASS** |
| soak RSS start → end (30 min) | — | — | — | — | 128.2 → 188.7 MiB (2-min warm-up 183.1; peak 291.3) | flat **PASS** |
| tick storm units done / households | **1000 / 1000 PASS** | — | — | — | — | equal |

Notes (P5c):

- **Machine:** 16 vCPU (`nproc` 16), AMD Ryzen 9 5900HX, 29 GiB RAM, WSL on
  rootless podman (no Docker daemon). Host ran Prometheus, Grafana, Jaeger and
  k6 alongside the app.
- **Image:** `localhost/choretle:observability`. The four scenario runs used
  digest `8943ed418866` (built in P5b). The soak used the follow-up rebuild
  digest `62a5654bf45d`, whose only app change is the lazy process-metrics fix
  plus its regression test; the scenario numbers were not re-run on it.
- **Commands:** podman API on `/tmp/opencode/podman-sock/podman.sock`, then
  `docker compose -f docker-compose.loadtest.yml ...`; k6 invoked as
  `--profile load run --rm --no-deps k6 run /scripts/<scenario>.js`.
  - Fresh DB: `down -v` → `up -d postgres` → `scripts/migrate.mjs` →
    `scripts/loadseed.mjs --households 1000 --timing` (24.5–29.4 s). Re-seeded
    (~25–29 s) before each scenario so completions were not pre-exhausted.
  - Baseline: 09:18:11–09:20:13 local (2 m).
  - Milestone: 09:20:48–09:29:50 (8 m 30 s ramp).
  - Spike: 09:30:36–09:32:05 (60 s + drain).
  - Burst: 09:32:44–09:37:47 (5 m).
  - Tick storm: fresh DB again, then scale overlay `--scale app=2 app
    prometheus jaeger`, 09:43:56–09:44:03 k6 wall.
  - Soak (follow-up): fresh DB + seed, 06:36:53–07:06:56 local next day,
    30 min at 25 rps on the rebuilt image, one replica.
  - Logs: `/tmp/opencode/p5c/{baseline,milestone,spike,burst,tick-storm,soak}.log`.
- **Milestone 5xx (2):** both were `POST /api/auth/kid` returning 500 with
  `getaddrinfo EAI_AGAIN postgres` in the app log at 17:20:54Z/17:20:57Z, i.e.
  container-DNS hiccups during the ramp. They are not app logic, but they are
  counted and the criterion is zero, so milestone fails it. The same hiccups
  caused the two `sign-in failed` (bell VU) lines. No 5xx occurred in baseline,
  spike, burst or the tick storm. The third `http_req_failed` request is not a
  5xx: it is a network error — `POST /api/auth/touch` was
  `read: connection reset by peer` at 17:29:08Z, so it has no HTTP response at
  all.
- **Milestone p99 (3.59 s):** p95 passed, but the tail contains 13.86 s
  requests while the ramp was filling the VU pool; median stayed at 9.63 ms.
  This is the wall the baseline is meant to expose; no threshold was tuned.
- **Spike/burst:** the single replica saturates. Spike completed only 1152 of
  ~12000 scheduled iterations (10848 dropped, "Insufficient VUs"), burst 23309
  + 6691 dropped. Failures are client request timeouts (27 spike, 99 burst), no
  5xx. Latency and error-rate criteria fail at these rates.
- **Pool wait:** `max_over_time(choretle_db_pool_waiting[30m]) = 0` on both
  replicas; max idle/total were 2 and 6 respectively. Per the runbook the
  criterion reads the scrape-time gauge, so p95 is 0 (nothing ever waited).
- **Event-loop baseline (follow-up):** `baseline.js` 2 min @ 10 rps,
  14:13:18–14:15:20Z, rebuilt image `62a5654bf45d`, Prometheus 5 s scrape,
  prom-client 10 s collection. Exact queries, evaluated at
  `time=2026-12-08T14:15:20Z`:
  `max_over_time(choretle_process_nodejs_eventloop_lag_<g>_seconds[2m2s])` and
  `avg_over_time(...)` for `<g>` in `p50,p90,p99,max,mean`. Results:
  p50 mean 10.4 / max 17.1 ms; p90 mean 13.3 / max **76.3 ms**;
  p99 mean 46.1 / max **454.0 ms**; `max` gauge mean 93.9 / max **503.3 ms**;
  `mean` gauge mean 12.3 / max 41.6 ms. So p90 is under 100 ms, p99/max are
  not; prom-client has no p95. (The run still had 4 `EAI_AGAIN` 5xx from the
  host's flaky container DNS; those inflate request latency, not the JS loop.
  A first attempt had 6. No app traffic was changed.)
- **Tick storm proof** (`node deploy/loadtest/verify-tick-storm.mjs`):
  `runs=8 planned=1000 done=1000 failed=0 jobs_created=0`, `done=1000` units,
  one row per household, none running, no duplicates, `jobs_created=0` → PASS.
  k6 saw 8/8 forced ticks return 200, each 5.59–5.62 s client-side.
  `units_planned` counts rows actually inserted, so one of the eight racing
  runs records 1000 and the rest 0; the sum is the invariant (documented in
  step 6 above). The suspected `~8000` planned total did **not** reproduce.
- **Process RSS / event-loop lag (fixed in the follow-up):** the original P5c
  image exposed **no** `choretle_process_*` series: `register()` runs in
  Turbopack's instrumentation graph while `/api/metrics` renders the route
  graph's separate module/`Registry` instance, so `collectDefaultMetrics` was
  stranded in the other copy. `renderMetrics()` now calls the idempotent
  `collectProcessMetrics()` too (with a comment explaining the graph split);
  the `register()` call stays. Verified in the rebuilt image:
  `curl localhost:3100/api/metrics | grep choretle_process` returns 85 series,
  including `choretle_process_process_resident_memory_bytes`. The soak's
  `lib.js` RSS regex was also corrected for the real double-`process` name.
  The process defaults expose `choretle_process_nodejs_eventloop_lag_*`
  (p50/p90/p99/max/mean gauges, no p95 — do not invent one). A dedicated 2-min
  baseline @ 10 rps measured p90 max 76 ms, p99 max 454 ms and max 503 ms; the
  earlier soak observation was p99 max 138 ms. Recorded as a measurement, with
  no threshold tuned.
- **Soak:** **PASS.** 30 min @ 25 rps, 26.0 rps actual, 46 835 requests,
  0.00 % failed, **0** 5xx, 103 dropped iterations. p50/p90/p95/p99 =
  11.45 / 29.45 ms / 68.83 ms / 1.75 s (max 12.54 s). RSS at 2-min warm-up
  183.1 MiB → 188.7 MiB at end (+5.6 MiB, +3.1 %; peak 291.3 MiB, still under
  the +128 MiB +25 % limit), so the k6 flat-memory check passed 58/58. Pool
  waiting p95 over the 360 scrape samples was 0; it spiked to 133 waiters
  transiently (`max`, mean 0.9), which the p95 criterion does not hide.
- **Rig fixes exposed by the run** (scripts only; no app code):
  1. k6 `2.4.0` resets each VU cookie jar after every iteration by default.
     Without `noCookiesReset: true` every request after the first iteration was
     unauthenticated (307 redirect loops, ~2 % `http_req_failed`). Added to all
     scenario options.
  2. A parent signing in with a PIN receives a `__Host-cs-tablet`
     (`tablet_adult`) session, not `__Host-cs-kid`. The rig only looked for the
     kid cookie, so one VU per household aborted with "sign-in failed". It now
     accepts either.
  3. The app sets `Secure` on the session cookie; k6 will not send a secure
     cookie over the rig's plain-HTTP `app:3000`, and a `touch` response
     replaces the manually-set non-secure jar cookie. `lib.js` now sends the
     session token explicitly on each request instead of trusting the jar.
  4. The soak's RSS parser expected `choretle_process_resident_memory_bytes`,
     but prom-client prefixes its own `process_resident_memory_bytes` → the real
     name is `choretle_process_process_resident_memory_bytes`. The regex now
     accepts both, so the memory check actually samples instead of failing null.
- **Thresholds tuned:** none. The only edits were the four rig bugs above and
  the lazy process-metrics fix; no PASS criterion was relaxed.

### P5b smoke observations (not the baseline)

These were recorded while validating the rig, on a 1000-household seed in the
compose Postgres, and are here only so P5c knows the plumbing works:

- **One forced tick, single app replica, 1000 households: 20.45 s wall**
  (`POST /api/internal/tick` → 200, `unitsDone=1000`, `unitsFailed=0`,
  `jobsCreated=0`). The 5-minute-per-replica criterion has plenty of headroom
  at one replica; the storm is what stresses contention.
- `verify-tick-storm.mjs` passed every assertion on that run: 1000 `done`
  units, one row per household, no running unit, no duplicates,
  `jobs_created=0`.
- A tiny real sign-in probe (2 VUs, 4 iterations: picker → kid cookie → jobs,
  leaderboard, bell, touch) had 20/20 checks pass, 0% failed.
- k6 smoke latency on an idle box: p95 ≈ 251 ms for the 5-route probe. Not
  comparable to the mixed scenarios.

## Gotchas

- `deploy/loadtest/users.json` contains plaintext PINs and picker tokens by
  design and is gitignored. Do not paste it into issues/logs.
- The rate limiter is per-process and per-user: successful sign-ins clear
  `pin:<userId>`, so the churn uses correct PINs and never trips the lock. A
  wrong PIN would count toward 5 failures / 15 min.
- The seed is idempotent for `seed-load-*` only; it never touches demo or other
  `seed-*` data. For a clean baseline use a dedicated database (`down -v`).
- Completions are real writes (`PUT /api/jobs/[jobId]` → `done`) and are bounded
  by the seeded work: when a VU's eligible jobs are exhausted the mix falls back
  to a board read, keeping the request count honest. Re-seed before comparing
  runs.
- Prometheus scrapes every replica via DNS service discovery (`dns_sd_configs`),
  so the pool gauges and tick duration are not hidden behind one container.
- Rootless podman + Compose occasionally does not surface a container's health
  status to a `service_healthy` dependency gate, so `up` can appear to hang
  while Postgres is in fact ready. Nudge it with
  `podman healthcheck run choretle-postgres-1` (and for the app,
  `choretle-app-1`), or re-run with `--no-recreate`. Docker Compose does not
  need this.
