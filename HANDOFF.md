# Choretle Project Handoff Notes

> **Historical document.** It records the project as it stood in Aug 2026 and is not maintained.
> `AGENTS.md` → Work State is where the current state lives; read that first.

## Current State (as of Aug 23, 2026)

### Repository
- **URL**: https://github.com/johngarciasre/choretle.git
- **Branches**: `main` and `production` both on origin. `main` is the active line (it carries all the
  chore-generation work, completed 30 Nov 2026); `production` is behind it and is **promoted only by a
  human on GitHub** — agents never write to it, local or remote.
- **Owner**: johngarciasre (GitHub)
- **Active user accounts**: johngarciasre & assimilative-john (both authenticated via `gh auth`)

### Tech Stack
- **Framework**: Next.js 16.3.1 (App Router, Turbopack default bundler)
- **Language**: TypeScript
- **Styling**: Tailwind CSS
- **ORM**: Drizzle ORM v0.45.2
- **Database**: Hybrid strategy
  - PostgreSQL via `postgres-js` when `POSTGRES_URL` env var is set
  - In-memory SQLite via `better-sqlite3` as fallback (local dev)
- **Auth**: Supabase Auth (`@supabase/ssr`) with `dev-session` cookie for local dev mode
- **Testing**: Vitest (544 tests, all passing)

### Architecture Overview
```
src/
├── app/
│   ├── page.tsx                          # Home page
│   ├── api/                              # API routes (all server-only)
│   │   ├── auth/signin/route.ts          # Sign in endpoint
│   │   ├── auth/signup/route.ts          # Sign up endpoint
│   │   ├── dashboard/route.ts            # Dashboard data
│   │   ├── family/route.ts               # Family CRUD
│   │   ├── family/join/route.ts          # Join family via code
│   │   ├── jobs/route.ts                 # Job CRUD
│   │   ├── reports/route.ts              # Reports
│   │   ├── rotations/route.ts            # Rotation CRUD (GET list, POST upsert, DELETE)
│   │   ├── rotations/[rotationId]/route.ts  # Single rotation delete
│   │   ├── schedules/generate/route.ts   # Auto-generate jobs from slates
│   │   ├── swap-meet/route.ts            # Swap/rotate assignments
│   │   ├── tasks/route.ts                # Task CRUD
│   │   └── tasks/subtasks/route.ts       # Subtask management
│   ├── teams/route.ts                    # Team CRUD (GET list, POST create)
│   ├── users/route.ts                    # User management (GET members, PUT/PATCH update)
│   ├── auth/signin/page.tsx              # Sign in page
│   ├── auth/signup/page.tsx              # Sign up page
│   ├── dashboard/page.tsx                # Dashboard view
│   ├── family/page.tsx                   # Family settings
│   ├── jobs/[jobId]/page.tsx             # Job detail page
│   ├── profile/[id]/page.tsx             # User profile
│   ├── reports/page.tsx                  # Reports view
│   ├── rotations/page.tsx                # Rotation board
│   ├── swap-meet/page.tsx                # Swap assignments UI
│   └── tasks/[taskId]/page.tsx           # Task detail page
├── components/
│   ├── AssignmentCard.tsx                # Drag-drop assignment card
│   ├── Leaderboard.tsx                   # Points leaderboard
│   └── RotationBoard.tsx                 # Rotation board with drag-drop
├── db/
│   ├── drizzle.ts                        # DB initialization (lazy pattern)
│   ├── schema.ts                         # Drizzle schema definitions (PostgreSQL types)
│   └── schema-sqlite.sql                 # SQLite DDL (for local fallback)
└── lib/
    ├── rotation.ts                       # Pure rotation assignment logic
    ├── rotation.test.ts                  # Tests for rotation functions
    ├── slateAutoGen.ts                   # Slate-to-list job generation
    ├── points.ts                         # Points calculation
    ├── jobStatus.ts                      # Job status transition enforcement
    ├── subtask.ts                        # Subtask management
    ├── dev-auth.ts                       # Dev mode auth: parseDevSession(), getDevUserFromRequest()
    ├── db/service.ts                     # Server-side DB operations
```

### Middleware & Auth Flow
- **`middleware.ts`** — Runs before API routes. Extracts user from either Supabase JWT (prod) or `dev-session` cookie (dev). Sets `x-user-id`, `x-family-id`, `x-email` headers for downstream API routes. Redirects unauthenticated requests to `/auth/signin`.
- **`src/lib/dev-auth.ts`** — Dev mode helpers: `parseDevSession()` decodes base64 session cookie; `getDevUserFromRequest()` extracts user from request headers or cookie fallback.

### Key Components & Files
1. **`src/db/drizzle.ts`** — Lazy DB initialization. Exports `initDb()` async function and `getRawDb()` for raw SQL operations. Uses `better-sqlite3` with Drizzle ORM for SELECT queries; raw SQL for INSERT/UPDATE (Drizzle insert has stack overflow bug).
2. **`src/lib/db/service.ts`** — Server-only service layer with lazy `ensureDb()` pattern for all operations. Re-exports `canTransition`, `getValidNextStatuses`, and `calculateJobPoints`.
3. **`src/lib/rotation.ts`** — Pure functions: `getRotationForDate()`, `calculateRotationAssignment()`, `getRotationSchedule()`, `canSwapRotations()`, `swapRotations()`, `getUpcomingAssignments()`.
4. **`src/lib/slateAutoGen.ts`** — Auto-generates jobs from slates using rotation assignment logic. Calls `autoGenerateJobs()` which iterates active slates and creates jobs per user based on their rotation position.
5. **`src/app/api/schedules/generate/route.ts`** — POST endpoint that triggers `autoGenerateJobs()` for a family on a target date.

### How Rotation Works
1. Each **slate** has associated **rotations** (user assignments with order + intervalDays).
2. For a given slate and date, `getRotationForDate()` determines which user is assigned by:
   - Filtering active rotations for the slate
   - Using earliest createdAt as reference start date
   - Calculating days elapsed → cycle count → index into sorted rotations array
3. `calculateRotationAssignment()` maps slate tasks to users based on rotation assignment.
4. Jobs are created with `assignedTo` set to the assigned user via rotation logic.

### How Auto-Generation Works
1. User calls `/api/schedules/generate` POST with familyId and targetDate.
2. `autoGenerateJobs()` fetches all active slates for the family.
3. For each slate:
   - Gets slate tasks and rotations from DB
   - If rotations exist: uses `calculateRotationAssignment()` to map tasks → users
   - Creates jobs with `assignedTo` set; if no rotations, creates unassigned jobs
4. Jobs are created with status "todo" and due date = targetDate.

### How Swapping Works
1. User calls `/api/swap-meet` POST with familyId, slateId, rotationId1, rotationId2.
2. Validates swap using `canSwapRotations()` (same slate, different users).
3. Uses `swapRotationEntries()` in service.ts to swap order values in DB.
4. Creates history entry for audit trail.

### Build & Test
- **Build**: `npm run build` — compiles with Turbopack, all routes registered.
- **Test**: `npm test` — 544 tests passing across 17 files.
- **Dev server**: `npm run dev` — runs on port 3000 by default.

### Known Issues / Gaps
1. **Drizzle ORM insert bug** — `db.insert(schema.table).values()` causes infinite recursion (`orderSelectedFields` stack overflow) in `drizzle-orm/better-sqlite3`. Workaround: use raw SQL via `getRawDb().prepare()` for INSERT/UPDATE operations; Drizzle SELECT works fine.
2. **Middleware redirect bug** — Fixed: changed relative URL to absolute URL using `new URL("/auth/signin", request.url)`.
3. **DB service types** — All functions use `any` for query results due to Drizzle's limited type inference with SQLite fallback.
4. **Swap UI incomplete** — The swap-meet page has placeholder inputs; needs real form integration with rotation IDs.
5. **SQLite file-based** — Uses `process.cwd()/.choretle-dev.sqlite`; data persists across requests during development.

### Next Steps
1. **Integration tests** ✅ — Fixed by rewriting to use raw better-sqlite3 queries directly (avoids Drizzle ORM infinite recursion bug). All 127 tests passing.
2. **Error handling** ✅ — All API routes have try/catch with proper status codes.
3. **Auth middleware** ✅ — Supabase Auth middleware now enforces JWT/session tokens on all `/api/*` routes. Replaced custom JWT system (`src/lib/auth.ts`) with `@supabase/ssr` Edge-compatible client. Signin/signup/signout routes updated.
4. **Swap UI completion** ✅ — Rotation dropdowns wired to real API data via `/api/swap-meet`; share slate functionality added with modal; POST creates `swap_meet` entries.
5. **SQLite persistence** ✅ — Replaced `:memory:` with file-based SQLite (`process.cwd()/.choretle-dev.sqlite`). Configure via `SQLITE_PATH` env var.
6. **Deployment** ✅ — `.env.local` updated with clear instructions for Supabase deployment and credentials. Removed JWT_SECRET requirement.
7. **Reports API** ✅ — Implemented all 5 report types (daily, done, task, member, wallboard) with real data queries via Drizzle ORM.
8. **User Profile View** ✅ — Fetches user's assigned slates, active lists, current score, completed jobs with category info and streaks.
9. **Task/Job View Details** ✅ — Task view shows name/details/status change affordance/comments/history; Job view shows truncated task info with workflow controls and auto-point awarding on completion.
10. **Team Management UI/API** ✅ — Teams can be created/assigned users/toggled; API endpoints for team creation, member assignment, and family settings updates.
11. **Consistent Header** ✅ — All pages now use `PageShell` with `NavBar` for consistent navigation across the app.
12. **CRUD for Slates** ✅ — Slates list view has delete capability (hover to reveal trash icon); API routes use middleware headers (`x-family-id`).
13. **CRUD for Tasks** ✅ — Task page has create/edit/delete modal UI with tag selection; POST/PUT/DELETE operations wired through API routes.
14. **CRUD for Rotations** ✅ — New `/api/rotations` endpoint (GET/list, POST/upsert, DELETE); RotationBoard supports drag-and-drop between slates and removal via X button + drop zone.
15. **Tags API** ✅ — Added PUT and DELETE methods to tags route; tasks API routes updated to use middleware headers.

### Next Steps (Active)
- **Auth & Family Management** ✅ — Fixed critical auth/family bugs:
  - Middleware matcher updated to `/(.*.*)` to ensure headers are set for ALL routes including API routes
  - Dev session cookie sync: signin/signup now use consistent DEV_USERS keys instead of raw string IDs, fixing userId mismatch between cookie and DB
  - Dynamic route param extraction: added `getFamilyIdFromPath()` helper to parse `[familyId]` from URL path (Next.js App Router params not accessible via request.params in dev mode)
  - SQLite column naming: fixed `updatedAt` → `updated_at` in family PATCH handler (Drizzle ORM for SQLite uses raw column names in `.set()`)
  - Team management API routes completed with proper auth checks

### Next Steps (Future)
1. **Integration tests** — Add more integration tests for new API routes (rotations, tags CRUD).
2. **Supabase Deployment** — Set up Supabase project with real PostgreSQL database and configure `.env.local` credentials.
3. **Email Verification & Magic Links** — Enable email confirmation flows in Supabase dashboard as desired.
4. **Feature Expansion** — Add more views/reports or integrations based on user feedback.

### Commands Reference
```bash
npm run build          # Production build
npm run dev            # Development server (uses SQLite if POSTGRES_URL unset)
npm test               # Run tests (544 passing)
npm run lint           # Lint check (if configured)
gh auth status         # Check GitHub CLI auth
git push origin main   # Push to remote
```

### Key Dependencies
- next@16.3.1
- drizzle-orm@0.45.2
- postgres-js (dynamic import for PostgreSQL)
- better-sqlite3@^13.0.3 (native addon excluded from client-side)
- vitest (testing)

### Environment Variables
- `POSTGRES_URL` — PostgreSQL connection string (optional, unset = SQLite fallback)
- `SQLITE_PATH` — File path for SQLite database (default: `process.cwd()/.choretle-dev.sqlite`)
- `AUTH_MODE=dev` — Development mode uses in-memory dev users instead of Supabase Auth

### Dev Mode Auth
- Session cookie: `dev-session=<base64-encoded-json>` containing `{ id, email, name, role, familyId }`
- Created by signin/signup routes when `AUTH_MODE=dev`
- Middleware (`middleware.ts`) reads this cookie to set `x-user-id` / `x-family-id` headers for API routes
