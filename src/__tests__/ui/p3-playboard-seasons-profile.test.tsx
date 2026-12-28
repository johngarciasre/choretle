// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const mockNav = { pathname: "/profile/u-bobby", params: { id: "u-bobby" } as Record<string, string> };
vi.mock("next/navigation", () => ({
  usePathname: () => mockNav.pathname,
  useParams: () => mockNav.params,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("canvas-confetti", () => ({ default: vi.fn() }));

import UserProfilePage from "@/app/profile/[id]/page";
import SeasonsPage from "@/app/seasons/page";
import CeremonyPage from "@/app/seasons/[id]/ceremony/page";

describe("P3 Playboard Mode II (Profiles, Seasons, Ceremony)", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    mockNav.pathname = "/profile/u-bobby";
    mockNav.params = { id: "u-bobby" };
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "http://localhost/profile/u-bobby", reload: vi.fn() },
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  it("hides Change profile photo for restricted tablet_adult viewing another profile, fixes Hard Worker emoji, and buckets 7-day chart in household timezone", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-27T18:00:00.000Z"));

    const completedJobs = [
      // 2026-12-26T05:30:00Z is Friday 2026-12-25 21:30 PST in America/Los_Angeles
      {
        id: "j-tz",
        name: "Friday Late Chore",
        taskName: "Kitchen",
        points: 10,
        completedAt: "2026-12-26T05:30:00.000Z",
      },
      ...Array.from({ length: 5 }, (_, idx) => ({
        id: `j-${idx}`,
        name: `Earlier Chore ${idx}`,
        taskName: "General",
        points: 5,
        completedAt: "2026-12-20T20:00:00.000Z",
      })),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-carol", email: "carol@brady.bunch", name: "Carol Brady", role: "parent" },
              householdId: "hh-1",
              householdTimezone: "America/Los_Angeles",
              kind: "tablet_adult",
              canAuthor: false,
              canApprove: false,
              pointsEnabled: true,
              leaderboardEnabled: true,
            }),
          };
        }
        if (url.startsWith("/api/profile/u-bobby")) {
          return {
            ok: true,
            json: async () => ({
              user: {
                id: "u-bobby",
                name: "Bobby Brady",
                email: null,
                role: "child",
                pointsTotal: 35,
                streakCount: 2,
                createdAt: "2026-12-01T00:00:00.000Z",
              },
              completedJobs,
              pointsLedger: [],
              jobs: [],
              backlog: null,
            }),
          };
        }
        if (url.startsWith("/api/coupons")) {
          return { ok: true, json: async () => ({ coupons: [] }) };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<UserProfilePage />);
    expect(await screen.findByRole("heading", { name: "Bobby Brady", level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change profile photo" })).not.toBeInTheDocument();

    expect(document.body.textContent).not.toContain("\u{1F6BE}");
    expect(screen.getByText("Hard Worker").closest("div")?.textContent).toContain("💪");

    const friBar = screen.getByLabelText(/2026-12-25.*10 pts/i);
    expect(friBar).toBeInTheDocument();
    const satBar = screen.getByLabelText(/2026-12-26.*0 pts/i);
    expect(satBar).toBeInTheDocument();
    expect(screen.getByText("35 pts").querySelectorAll("svg")).toHaveLength(1);
  });

  it("allows a member to change their own profile photo even when canAuthor is false", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-bobby", email: null, name: "Bobby Brady", role: "child" },
              householdId: "hh-1",
              householdTimezone: "America/Los_Angeles",
              kind: "kid",
              canAuthor: false,
              canApprove: false,
              pointsEnabled: true,
              leaderboardEnabled: true,
            }),
          };
        }
        if (url.startsWith("/api/profile/u-bobby")) {
          return {
            ok: true,
            json: async () => ({
              user: {
                id: "u-bobby",
                name: "Bobby Brady",
                email: null,
                role: "child",
                pointsTotal: 10,
                streakCount: 1,
                createdAt: "2026-12-01T00:00:00.000Z",
              },
              completedJobs: [],
              pointsLedger: [],
              jobs: [],
              backlog: null,
            }),
          };
        }
        if (url.startsWith("/api/coupons")) {
          return { ok: true, json: async () => ({ coupons: [] }) };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<UserProfilePage />);
    expect(await screen.findByRole("button", { name: "Change profile photo" })).toBeInTheDocument();
  });

  it("SeasonsPage shows retry error state instead of 'Seasons are off' on 500", async () => {
    mockNav.pathname = "/seasons";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-1", name: "Mike", role: "parent" },
              householdId: "hh-1",
              pointsEnabled: true,
              leaderboardEnabled: true,
            }),
          };
        }
        if (url === "/api/seasons") {
          return { ok: false, status: 500, json: async () => ({ error: "Boom" }) };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<SeasonsPage />);
    expect(await screen.findByRole("button", { name: /Try again/i })).toBeInTheDocument();
    expect(screen.queryByText("Seasons are off")).not.toBeInTheDocument();
  });

  it("CeremonyPage shows retry error state instead of 'Season not found' on 500", async () => {
    mockNav.pathname = "/seasons/season-1/ceremony";
    mockNav.params = { id: "season-1" };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-1", name: "Mike", role: "parent" },
              householdId: "hh-1",
            }),
          };
        }
        if (url === "/api/seasons/season-1") {
          return { ok: false, status: 500, json: async () => ({ error: "Boom" }) };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<CeremonyPage />);
    expect(await screen.findByRole("button", { name: /Try again/i })).toBeInTheDocument();
    expect(screen.queryByText("Season not found")).not.toBeInTheDocument();
  });
});
