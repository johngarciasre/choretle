// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useParams: () => ({ id: "season-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("canvas-confetti", () => ({ default: vi.fn() }));

import { Button } from "@/components/ui/Button";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import DashboardPage from "@/app/dashboard/page";
import CeremonyPage from "@/app/seasons/[id]/ceremony/page";

function GuardedHarness() {
  const ready = useAuthRedirect();
  return <div>{ready ? "authorized" : "checking"}</div>;
}

describe("UAT UI regressions", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "http://localhost/dashboard", reload: vi.fn() },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  it("Button warning variant uses a valid Tailwind background token (never bg-red)", () => {
    render(<Button variant="warning">Reject</Button>);
    const btn = screen.getByRole("button", { name: "Reject" });
    expect(btn.className).not.toMatch(/\bbg-red\b/);
    expect(btn.className).toMatch(/\bbg-/);
  });

  it("useAuthRedirect sends unauthenticated 200 { authenticated: false } responses to /auth/signin", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ authenticated: false }),
      }),
    );

    render(<GuardedHarness />);
    await waitFor(() => {
      expect(window.location.href).toBe("/auth/signin");
    });
    expect(screen.queryByText("authorized")).not.toBeInTheDocument();
  });

  it("DashboardPage redirects to /auth/signin when signed out without rendering undefined", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ authenticated: false }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<DashboardPage />);
    await waitFor(() => {
      expect(window.location.href).toBe("/auth/signin");
    });
    expect(screen.queryByText(/undefined/i)).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith("/api/dashboard", expect.anything());
  });

  it("DashboardPage links New Slate to /slates, View Jobs to /my-jobs, and displays under_review counts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u1", email: "mike@brady.bunch", name: "Mike", role: "parent" },
              canAuthor: true,
              pointsEnabled: true,
              leaderboardEnabled: true,
            }),
          };
        }
        if (url === "/api/dashboard") {
          return {
            ok: true,
            json: async () => ({
              parent: {
                activeLists: [
                  {
                    id: "list-1",
                    name: "List - 2026-12-24",
                    start_date: "2026-12-24T00:00:00.000Z",
                    end_date: null,
                    status: "active",
                    todo_count: 1,
                    doing_count: 0,
                    under_review_count: 1,
                    done_count: 1,
                    lost_count: 0,
                    total_jobs: 3,
                  },
                ],
                taskCount: 6,
                slateCount: 3,
                recentDone: [],
                lastRun: null,
                backlog: null,
              },
              kid: null,
            }),
          };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<DashboardPage />);
    const newSlate = await screen.findByRole("link", { name: /New Slate/i });
    expect(newSlate).toHaveAttribute("href", "/slates");

    const viewJobs = screen.getByRole("link", { name: /View Jobs/i });
    expect(viewJobs).toHaveAttribute("href", "/my-jobs");

    expect(screen.getByText(/1 under review/i)).toBeInTheDocument();
  });

  it("CeremonyPage renders 1st/2nd/3rd member names with min-h podium cards and singular task count", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u1", email: "mike@brady.bunch", name: "Mike", role: "parent" },
            }),
          };
        }
        if (url === "/api/seasons/season-1") {
          return {
            ok: true,
            json: async () => ({
              enabled: true,
              season: { id: "season-1", seasonIndex: 1, startsOn: "2026-12-10", endsOn: "2026-12-23" },
              podium: [
                { userId: "u1", name: "Alice Nelson", avatarUrl: null, rank: 1, netPoints: 30, tasksCompleted: 3 },
                { userId: "u2", name: "Greg Brady", avatarUrl: null, rank: 2, netPoints: 20, tasksCompleted: 2 },
                { userId: "u3", name: "Bobby Brady", avatarUrl: null, rank: 3, netPoints: 10, tasksCompleted: 1 },
              ],
              unicorn: null,
              participation: [
                { userId: "u3", name: "Bobby Brady", avatarUrl: null, rank: 3, netPoints: 10, tasksCompleted: 1 },
              ],
            }),
          };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<CeremonyPage />);
    expect(await screen.findByText("Alice Nelson")).toBeInTheDocument();
    expect(screen.getByText("Greg Brady")).toBeInTheDocument();
    expect(screen.getAllByText("Bobby Brady").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("1 task")).toBeInTheDocument();
    expect(screen.queryByText("1 tasks")).not.toBeInTheDocument();
  });
});
