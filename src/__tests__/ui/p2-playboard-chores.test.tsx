// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const mockNav = { pathname: "/jobs", params: { jobId: "job-42" } as Record<string, string> };
vi.mock("next/navigation", () => ({
  usePathname: () => mockNav.pathname,
  useParams: () => mockNav.params,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

import ProfilesPage from "@/app/profiles/page";
import JobsPage from "@/app/jobs/page";
import MyJobsPage from "@/app/my-jobs/page";
import JobPage from "@/app/jobs/[jobId]/page";
import KanbanBoard from "@/components/KanbanBoard";
import PhotoCarousel from "@/components/PhotoCarousel";

describe("P2 Playboard Mode I (PIN picker, Today's Mission, Touch Board, Job Detail)", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    mockNav.pathname = "/jobs";
    mockNav.params = { jobId: "job-42" };
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "http://localhost/jobs", reload: vi.fn() },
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

  it("ProfilesPage supports Backspace, removes aria-live PIN leak, and shows not-set-up on 401", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/profiles") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              household: { id: "hh-1", name: "Brady", theme: "teal" },
              profiles: [{ id: "u-bobby", name: "Bobby", avatarUrl: null }],
            }),
          };
        }
        if (url === "/api/kiosk/leaderboard") {
          return { ok: true, status: 200, json: async () => ({ enabled: false, members: [] }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }),
    );

    const { container } = render(<ProfilesPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Bobby/i }));
    expect(container.querySelector("[aria-live='polite']")).toBeNull();

    const slotGroup = screen.getByLabelText(/Entered picture code/i);
    fireEvent.click(screen.getByRole("button", { name: "Rocket" }));
    fireEvent.click(screen.getByRole("button", { name: "Star" }));
    expect(slotGroup).toHaveAttribute("data-filled", "2");

    fireEvent.click(screen.getByRole("button", { name: /Backspace/i }));
    expect(slotGroup).toHaveAttribute("data-filled", "1");

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(slotGroup).toHaveAttribute("data-filled", "0");

    // 401 shows not set up message
    cleanup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/profiles") return { ok: false, status: 401, json: async () => ({}) };
        return { ok: false, status: 401, json: async () => ({}) };
      }),
    );
    render(<ProfilesPage />);
    expect(await screen.findByText("This tablet is not set up yet.")).toBeInTheDocument();
  });

  it("JobsPage renders Today's Mission, uses fire emoji (never knife), places Next Up before Completed, and offers retry on error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-1", name: "Bobby", role: "child" },
              householdId: "hh-1",
              pointsEnabled: true,
              leaderboardEnabled: true,
            }),
          };
        }
        if (url.startsWith("/api/jobs/kanban")) {
          return {
            ok: true,
            json: async () => ({
              upcoming: [{ id: "j-1", name: "Sweep porch", description: null, points: 10, status: "todo", dueDate: null, slateName: "Daily" }],
              recentCompletions: [{ name: "Feed dog", points: 5, completedAt: new Date().toISOString() }],
              stats: { points_total: 15, weekly_done: 1 },
            }),
          };
        }
        if (url.startsWith("/api/profile/")) {
          return { ok: true, json: async () => ({ user: { streakCount: 3 } }) };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<JobsPage />);
    expect(await screen.findByRole("heading", { name: "Today's Mission" })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("🔪");
    expect(document.body.textContent).toContain("🔥");

    const nextUp = screen.getByRole("heading", { name: /Next Up/i });
    const recent = screen.getByRole("heading", { name: /Recently Completed/i });
    expect(nextUp.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("5 pts").querySelectorAll("svg")).toHaveLength(1);

    // Error state shows Try again instead of spinner
    cleanup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return { ok: true, json: async () => ({ authenticated: true, householdId: "hh-1", user: { id: "u-1" } }) };
        }
        return { ok: false, status: 500, json: async () => ({ error: "Boom" }) };
      }),
    );
    render(<JobsPage />);
    expect(await screen.findByRole("button", { name: /Try again/i })).toBeInTheDocument();
  });

  it("MyJobsPage and KanbanBoard fix emojis, use lifetime jobsCompleted for badges, hide empty Medals, and support backward touch moves", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-1", name: "Bobby", role: "child" },
              householdId: "hh-1",
              pointsEnabled: true,
              leaderboardEnabled: true,
            }),
          };
        }
        if (url.startsWith("/api/jobs/kanban")) {
          return {
            ok: true,
            json: async () => ({
              jobs: [
                { id: "j-1", name: "Mop floor", description: null, points: 10, status: "doing", due_date: null, slate_name: "Daily" },
                { id: "j-2", name: "Clean sink", description: null, points: 10, status: "under_review", due_date: null, slate_name: "Daily" },
              ],
              available: [],
              recentCompletions: [],
              stats: { points_total: 120, weekly_done: 4, jobsCompleted: 12 },
            }),
          };
        }
        if (url === "/api/medals") {
          return { ok: true, json: async () => ({ medals: [] }) };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<MyJobsPage />);
    expect(await screen.findByRole("heading", { name: "Household Board" })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("\u{1F6BE}");
    expect(document.body.textContent).toContain("💪");
    expect(screen.queryByRole("heading", { name: "Medals" })).not.toBeInTheDocument();
    // Lifetime jobsCompleted=12 unlocks Hard Worker even with 0 done on today's board
    expect(screen.getByText("Hard Worker").closest("div")?.textContent).toContain("💪");

    // KanbanBoard standalone check for D12 under_review badge and backward move
    cleanup();
    render(
      <KanbanBoard
        jobs={[
          { id: "j-1", name: "Mop floor", description: null, points: 10, status: "doing", due_date: null, slate_name: "Daily" },
          { id: "j-2", name: "Clean sink", description: null, points: 10, status: "under_review", due_date: null, slate_name: "Daily" },
        ]}
      />,
    );
    expect(screen.getByText("Under review").className).toContain("bg-amber-200");
    expect(screen.getByRole("button", { name: /Move to To do/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  });

  it("JobPage uses useParams(), hides Start/Done on non-owned chores while showing takeover CTA, and PhotoCarousel fixes broken v4 classes", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/auth/me") {
        return {
          ok: true,
          json: async () => ({
            authenticated: true,
            user: { id: "u-bobby", name: "Bobby", role: "child" },
            householdId: "hh-1",
            canAuthor: false,
            canApprove: false,
            pointsEnabled: true,
          }),
        };
      }
      if (url.startsWith("/api/jobs/job-42")) {
        return {
          ok: true,
          json: async () => ({
            id: "job-42",
            name: "Wash windows",
            description: "Outside windows",
            points: 15,
            status: "todo",
            assignedTo: "other-user",
            verifyRequired: false,
            comments: [],
            jobHistory: [],
            pendingReviews: [],
          }),
        };
      }
      if (url.startsWith("/api/photos")) {
        return { ok: true, json: async () => [] };
      }
      return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<JobPage />);
    expect(await screen.findByText("Wash windows")).toBeInTheDocument();
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/jobs/job-42"))).toBe(true);
    });
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Done" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask to take this chore" })).toBeInTheDocument();

    cleanup();
    const { container } = render(
      <PhotoCarousel
        objectId="job-42"
        photos={[
          { id: "p1", url: "https://example.com/1.jpg", isProbative: true },
          { id: "p2", url: "https://example.com/2.jpg", isProbative: false },
        ]}
      />,
    );
    expect(container.innerHTML).not.toMatch(/\bh-240\b|\bw-32\b|\bsh-48\b/);
    expect(screen.getByRole("button", { name: "Previous photo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next photo" })).toBeInTheDocument();
  });
});
