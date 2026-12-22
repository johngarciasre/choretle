import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/lib/logger.server", () => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

import { info as logInfo } from "@/lib/logger.server";
import { runMigrations, migrationFiles } from "@/db";

describe("migration logging", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("logs each applied migration through the server logger, not console", async () => {
    // No real DB: every version query reports "not applied", so every file runs.
    const driver = {
      exec: async () => {},
      query: async () => ({ rows: [], rowCount: 0 }),
    } as any;

    const files = migrationFiles();
    expect(files.length).toBeGreaterThan(0);

    await runMigrations(driver, false);

    expect((logInfo as any).mock.calls.map((call: unknown[]) => call[0])).toEqual(
      files.map((file) => `[db] applied migration ${file}`),
    );
  });

  it("stays quiet when quiet is set", async () => {
    const driver = {
      exec: async () => {},
      query: async () => ({ rows: [], rowCount: 0 }),
    } as any;

    await runMigrations(driver, true);

    expect(logInfo).not.toHaveBeenCalled();
  });
});
