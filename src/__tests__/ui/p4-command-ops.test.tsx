// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const redirectMock = vi.fn();
const mockNav = { pathname: "/dashboard" };
vi.mock("next/navigation", () => ({
  usePathname: () => mockNav.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  redirect: (...args: unknown[]) => redirectMock(...args),
}));

import DashboardPage from "@/app/dashboard/page";
import ReviewQueuePage from "@/app/reviews/page";
import ReportsPage from "@/app/reports/page";
import DashboardTasksPage from "@/app/dashboard/tasks/page";
import DashboardRotationsPage from "@/app/dashboard/rotations/page";
import DashboardProfilePage from "@/app/dashboard/profile/page";
import HouseholdSlugPage from "@/app/household/[slug]/page";
import SwapMeetPage from "@/app/swap-meet/page";

describe("P4 Command Mode I (Dashboard, Reviews, Reports, Legacy Redirects, Swap Meet)", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    redirectMock.mockReset();
    mockNav.pathname = "/dashboard";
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

  it("DashboardPage gates heading, quick links, and under_review action for restricted tablet_adult", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-carol", email: "carol@brady.bunch", name: "Carol", role: "parent" },
              householdId: "hh-1",
              kind: "tablet_adult",
              canAuthor: false,
              canApprove: false,
              pointsEnabled: true,
              leaderboardEnabled: true,
            }),
          };
        }
        if (url === "/api/dashboard") {
          return {
            ok: true,
            json: async () => ({
              parent: null,
              kid: {
                outstandingJobs: [
                  {
                    id: "j1",
                    name: "Vacuum",
                    status: "under_review",
                    points: 10,
                    description: null,
                    due_date: null,
                    slate_name: "Daily",
                  },
                ],
                pendingVerification: [],
                recentWins: [],
                stats: { points_total: 20, weekly_done: 1, monthly_done: 3 },
                streakCount: 2,
                currentStreak: 2,
              },
            }),
          };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<DashboardPage />);
    expect(await screen.findByRole("heading", { name: "Carol's Dashboard" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Parent Dashboard" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /View Rotations/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Manage Tasks/i })).not.toBeInTheDocument();
    expect(screen.getByText("Under review")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Start Task" })).not.toBeInTheDocument();
    expect(screen.getByText("10").querySelectorAll("svg")).toHaveLength(1);
  });

  it("DashboardPage renders Household Command Center with user_name on recent completions for authors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-mike", email: "mike@brady.bunch", name: "Mike", role: "parent" },
              householdId: "hh-1",
              canAuthor: true,
              canApprove: true,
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
                    name: "List - 2026-12-27",
                    start_date: "2026-12-27T00:00:00.000Z",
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
                recentDone: [
                  {
                    name: "Mop floor",
                    completed_at: new Date().toISOString(),
                    user_name: "Greg Brady",
                  },
                ],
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
    expect(
      await screen.findByRole("heading", { name: "Household Command Center" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Greg Brady/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /New Slate/i })).toHaveAttribute("href", "/slates");
    expect(screen.getByRole("link", { name: /View Jobs/i })).toHaveAttribute("href", "/my-jobs");
    expect(screen.getByText(/1 under review/i)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("●");
    const progressBar = screen.getByRole("img", { name: /33% done/i });
    expect(progressBar.querySelector(".bg-teal")).toBeNull();
    expect(progressBar.querySelector(".bg-coral")).not.toBeNull();
    expect(progressBar.querySelector(".bg-amber-400")).not.toBeNull();
    expect(screen.getByText(/1 to do/i).querySelector(".bg-emerald-600")).not.toBeNull();
    expect(screen.getByText(/1 done/i).querySelector(".bg-coral")).not.toBeNull();
  });

  it("ReviewQueuePage wraps loading in PageShell and displays points and takeover participant names", async () => {
    mockNav.pathname = "/reviews";
    let resolveReviews: ((value: unknown) => void) | undefined;
    const reviewsPromise = new Promise((resolve) => {
      resolveReviews = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-mike", name: "Mike", role: "parent" },
              householdId: "hh-1",
              canAuthor: true,
              canApprove: true,
              pointsEnabled: true,
            }),
          };
        }
        if (String(url).startsWith("/api/reviews")) {
          return reviewsPromise;
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<ReviewQueuePage />);
    expect(await screen.findByRole("main")).toBeInTheDocument();

    resolveReviews?.({
      ok: true,
      json: async () => [
        {
          id: "rev-1",
          jobId: "j-1",
          jobName: "Clean garage",
          jobPoints: 15,
          jobStatus: "under_review",
          jobAssignedTo: "u-greg",
          kind: "completion",
          status: "pending",
          notes: null,
          requestedBy: "u-greg",
          requestedByName: "Greg Brady",
          reviewerId: null,
          reviewerName: null,
          fromAssignee: null,
          fromAssigneeName: null,
          toAssignee: null,
          toAssigneeName: null,
          decisionSource: null,
          decidedAt: null,
          createdAt: "2026-12-27T10:00:00.000Z",
          updatedAt: "2026-12-27T10:00:00.000Z",
          expiresAt: null,
        },
        {
          id: "rev-2",
          jobId: "j-2",
          jobName: "Walk dog",
          jobPoints: 10,
          jobStatus: "todo",
          jobAssignedTo: "u-greg",
          kind: "takeover",
          status: "pending",
          notes: null,
          requestedBy: "u-cindy",
          requestedByName: "Cindy Brady",
          reviewerId: null,
          reviewerName: null,
          fromAssignee: "u-greg",
          fromAssigneeName: "Greg Brady",
          toAssignee: "u-cindy",
          toAssigneeName: "Cindy Brady",
          decisionSource: null,
          decidedAt: null,
          createdAt: "2026-12-27T10:00:00.000Z",
          updatedAt: "2026-12-27T10:00:00.000Z",
          expiresAt: null,
        },
      ],
    });

    expect(await screen.findByText("15 pts")).toBeInTheDocument();
    expect(screen.getByText(/Greg Brady → Cindy Brady/)).toBeInTheDocument();
  });

  it("ReportsPage separates D12 status pill from points pill on daily report", async () => {
    mockNav.pathname = "/reports";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-mike", name: "Mike", role: "parent" },
              householdId: "hh-1",
              householdTimezone: "America/Los_Angeles",
              pointsEnabled: true,
              leaderboardEnabled: true,
            }),
          };
        }
        if (String(url).startsWith("/api/reports")) {
          return {
            ok: true,
            json: async () => ({
              type: "daily",
              date: "2026-12-27",
              jobs: [
                {
                  id: "j-1",
                  name: "Sweep porch",
                  assigned_name: "Bobby",
                  points: 10,
                  status: "doing",
                },
              ],
            }),
          };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<ReportsPage />);
    expect(await screen.findByText("Sweep porch")).toBeInTheDocument();
    const statusBadge = screen.getByText("Doing");
    expect(statusBadge.className).toContain("bg-orange-700");
    expect(screen.getByText("10 pts")).toBeInTheDocument();
  });

  it("legacy dashboard sub-routes and household/[slug] call redirect()", () => {
    DashboardTasksPage();
    expect(redirectMock).toHaveBeenLastCalledWith("/tasks");
    DashboardRotationsPage();
    expect(redirectMock).toHaveBeenLastCalledWith("/rotations");
    DashboardProfilePage();
    expect(redirectMock).toHaveBeenLastCalledWith("/profile");
    HouseholdSlugPage();
    expect(redirectMock).toHaveBeenLastCalledWith("/household");
  });

  it("SwapMeetPage renders honest stub without calling /api/swap-meet", async () => {
    mockNav.pathname = "/swap-meet";
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/auth/me") {
        return {
          ok: true,
          json: async () => ({
            authenticated: true,
            user: { id: "u-mike", name: "Mike", role: "parent" },
            householdId: "hh-1",
          }),
        };
      }
      return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<SwapMeetPage />);
    expect(await screen.findByText("Swap Meet is not enabled yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Go to Rotations/i })).toHaveAttribute(
      "href",
      "/rotations",
    );
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/swap-meet"))).toBe(
      false,
    );
  });
});
