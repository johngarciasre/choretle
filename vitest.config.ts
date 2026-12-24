import { defineConfig } from "vitest/config";
import path from "path";
import dotenv from "dotenv";

// Load environment variables for tests
dotenv.config({ path: ".env.local" });

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    sequence: { concurrent: false },
    include: ["**/*.test.{ts,tsx}"],
    // Four workers, by request. Kept in the config rather than passed as a flag
    // so `npm run test:run`, `test:tz:*` and any bare `npx vitest` all honour it.
    // This host's default worker count also drives PGlite `resetDb` into hook
    // timeouts; capping it is the durable fix recorded in the ownership/reviews
    // handoff. Override with `--maxWorkers=N` for a one-off run.
    maxWorkers: 4,
    // Timezone pinning. The suite used to inherit whatever zone the machine
    // happened to be in, which is how a bug where the day's **UTC midnight**
    // was fed to a process-local `getDay()` survived a green run: on a UTC host
    // it is invisible, and west of UTC it filters a Tuesday chore against
    // Monday. Pin a zone that is *west* of UTC so that class fails here, and
    // override with TZ=... (see the test:tz:* scripts) to check the rest.
    // `TZ_PIN` records which of those happened, so the suite can insist the
    // *default* pin is western without forbidding a deliberate UTC run.
    env: {
      TZ: process.env.TZ || "America/Los_Angeles",
      TZ_PIN: process.env.TZ ? "override" : "default",
      // The route/integration harness signs in through the dev-auth path. Pin
      // the mode here so a clean checkout can run `npm run test:run` without
      // relying on a shell export or a developer's `.env.local`; production-
      // mode cases opt in explicitly with `vi.stubEnv("AUTH_MODE", "production")`.
      AUTH_MODE: "dev",
    },
    exclude: [
      "**/node_modules/**",
      "**/.next/**",
      "**/dist/**",
      "**/build/**",
      // Local agent worktrees are checkouts of this repo; running their copies
      // of the suite here resolves `@` back to this tree and reports duplicates.
      "**/.qwen/**",
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});
