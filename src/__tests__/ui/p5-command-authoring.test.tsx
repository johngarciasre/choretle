// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const mockNav = { pathname: "/tasks", params: { taskId: "task-99" } as Record<string, string> };
vi.mock("next/navigation", () => ({
  usePathname: () => mockNav.pathname,
  useParams: () => mockNav.params,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

import { ScheduleEditor } from "@/components/ScheduleEditor";
import TasksPage from "@/app/tasks/page";
import TaskPage from "@/app/tasks/[taskId]/page";
import SlatesPage from "@/app/slates/page";
import RotationsPage from "@/app/rotations/page";
import RotationBoard from "@/components/RotationBoard";
import type { SlateWithRotations } from "@/components/AssignmentCard";
import HouseholdPage from "@/app/household/HouseholdPage";
import { PointsSettingsSection } from "@/components/PointsSettingsSection";

describe("P5 Command Mode II (ScheduleEditor, Tasks, Slates, Rotations, Household Hub)", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    mockNav.pathname = "/tasks";
    mockNav.params = { taskId: "task-99" };
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "http://localhost/tasks", pathname: "/tasks", reload: vi.fn() },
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

  it("ScheduleEditor emits default weekly schedule on mount and uses bg-grape on month days", () => {
    const onChange = vi.fn();
    render(<ScheduleEditor value={null} onChange={onChange} />);

    expect(onChange).toHaveBeenCalledWith({
      type: "weekly",
      daysOfWeek: [1],
      interval: 1,
    });

    fireEvent.click(screen.getByRole("button", { name: "Day of Month" }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "monthly-day" }),
    );
    const dayOne = screen.getByRole("button", { name: "1" });
    expect(dayOne.className).toContain("bg-grape");
    expect(dayOne.className).not.toContain("bg-red-600");
  });

  it("TasksPage gates non-authors and TaskPage uses useParams(), PageShell on load/404, and w-20 subtask points input", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u-kid", name: "Bobby", role: "child" },
              householdId: "hh-1",
              canAuthor: false,
              pointsEnabled: true,
            }),
          };
        }
        return { ok: true, json: async () => [] };
      }),
    );

    render(<TasksPage />);
    expect(await screen.findByText("Leader access required")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Create Task/i })).not.toBeInTheDocument();

    cleanup();
    mockNav.pathname = "/tasks/task-99";
    let resolveTask: ((v: unknown) => void) | undefined;
    const taskPromise = new Promise((r) => {
      resolveTask = r;
    });
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/auth/me") {
        return {
          ok: true,
          json: async () => ({
            authenticated: true,
            user: { id: "u-mike", name: "Mike", role: "parent" },
            householdId: "hh-1",
            canAuthor: true,
            pointsEnabled: true,
          }),
        };
      }
      if (String(url).startsWith("/api/tasks/task-99")) return taskPromise;
      if (String(url).startsWith("/api/tags")) return { ok: true, json: async () => [] };
      if (String(url).startsWith("/api/tasks/subtasks")) return { ok: true, json: async () => [] };
      return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TaskPage />);
    expect(await screen.findByRole("main")).toBeInTheDocument();

    resolveTask?.({
      ok: true,
      json: async () => ({
        id: "task-99",
        name: "Clean fridge",
        description: "Wipe shelves",
        points: 20,
        tagIds: [],
      }),
    });

    expect(await screen.findByText("Clean fridge")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/tasks/task-99"))).toBe(true);
    const ptsInput = screen.getByPlaceholderText("Pts");
    expect(ptsInput.className).toContain("w-20");
    expect(ptsInput.className).not.toContain("w-80");

    // 404 wrapped in PageShell
    cleanup();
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
            }),
          };
        }
        if (String(url).startsWith("/api/tasks/task-99")) {
          return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
        }
        return { ok: true, json: async () => [] };
      }),
    );
    render(<TaskPage />);
    expect(await screen.findByText("Task not found")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
  });

  it("SlatesPage unlocks builder with 0 tags and single NavBar, keeps modal open on POST 500, and edits slate settings via PUT", async () => {
    mockNav.pathname = "/slates";
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/auth/me") {
        return {
          ok: true,
          json: async () => ({
            authenticated: true,
            user: { id: "u-mike", name: "Mike", role: "parent" },
            householdId: "hh-1",
            canAuthor: true,
            pointsEnabled: true,
          }),
        };
      }
      if (u.startsWith("/api/slates") && (!init?.method || init.method === "GET") && !u.includes("/tasks") && !u.includes("/adjustments")) {
        return {
          ok: true,
          json: async () => [
            {
              id: "slate-1",
              name: "Daily Chores",
              frequency: "weekly",
              interval: 1,
              schedule: JSON.stringify({ type: "weekly", daysOfWeek: [1, 3], interval: 1 }),
              assignmentMode: "rotate",
              isActive: true,
              taskCount: 1,
            },
          ],
        };
      }
      if (u.startsWith("/api/tasks")) {
        return {
          ok: true,
          json: async () => [{ id: "t-1", name: "Make bed", description: "", points: 5, tagIds: [] }],
        };
      }
      if (u.startsWith("/api/tags")) return { ok: true, json: async () => [] };
      if (u.includes("/tasks") && (!init?.method || init.method === "GET")) {
        return {
          ok: true,
          json: async () => ({ explicitTaskIds: ["t-1"], autoIncludeTagIds: [], tasks: [] }),
        };
      }
      if (u.includes("/adjustments")) return { ok: true, json: async () => [] };
      if (u.startsWith("/api/rotations")) return { ok: true, json: async () => ({ slates: [] }) };
      if (u.startsWith("/api/slates") && init?.method === "POST") {
        return { ok: false, status: 500, json: async () => ({ error: "Database down" }) };
      }
      if (u.startsWith("/api/slates/slate-1") && init?.method === "PUT") {
        return {
          ok: true,
          json: async () => ({
            id: "slate-1",
            name: "Evening Chores",
            frequency: "weekly",
            interval: 1,
            assignmentMode: "all",
            isActive: true,
          }),
        };
      }
      return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<SlatesPage />);
    expect(await screen.findByText("Daily Chores")).toBeInTheDocument();

    // Open New Slate modal, trigger 500 -> stays open with alert error
    fireEvent.click(screen.getByRole("button", { name: /New Slate/i }));
    fireEvent.change(screen.getByLabelText(/Slate Name/i), { target: { value: "Broken Slate" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Slate" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Database down|Failed to create/i);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // Edit slate settings inline via PUT
    fireEvent.click(screen.getByRole("button", { name: /Edit settings/i }));
    const editName = screen.getByLabelText(/Slate Name/i);
    fireEvent.change(editName, { target: { value: "Evening Chores" } });
    fireEvent.click(screen.getByLabelText(/Everyone/i));
    fireEvent.click(screen.getByRole("button", { name: "Save Settings" }));
    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes("/api/slates/slate-1") && init?.method === "PUT",
      );
      expect(putCall).toBeTruthy();
      const payload = JSON.parse(String(putCall![1].body));
      expect(payload.name).toBe("Evening Chores");
      expect(payload.assignmentMode).toBe("all");
    });

    // Open builder at 0 tags -> still renders builder and single NavBar
    fireEvent.click(screen.getByRole("button", { name: /Configure Tasks & Tags/i }));
    expect((await screen.findAllByText("Make bed")).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("No tags available")).not.toBeInTheDocument();
    expect(screen.getAllByRole("navigation", { name: "Primary navigation" })).toHaveLength(1);
  });

  it("RotationsPage removes Demo Household mock fallback; RotationBoard shows helpers, touch reorder, removes last assignee, fixes SVG viewBox, and hides pts when points off", async () => {
    mockNav.pathname = "/rotations";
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
              pointsEnabled: true,
            }),
          };
        }
        if (String(url).startsWith("/api/rotations")) {
          return { ok: false, status: 500, json: async () => ({ error: "Boom" }) };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<RotationsPage />);
    expect(await screen.findByRole("button", { name: /Try again/i })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Demo Household");

    cleanup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    let slates: SlateWithRotations[] = [
      {
        id: "s-1",
        name: "Kitchen",
        frequency: "weekly",
        interval: 1,
        assignmentMode: "rotate",
        assignments: [
          {
            id: "r-1",
            slateId: "s-1",
            userId: "u-alice",
            order: 1,
            holdsFor: 1,
            isActive: true,
            userName: "Alice Nelson",
            userRole: "helper",
            userPointsTotal: 40,
          },
        ],
      },
    ];
    const users = [
      {
        id: "u-alice",
        slateId: "",
        userId: "u-alice",
        order: 0,
        holdsFor: 1,
        isActive: true,
        userName: "Alice Nelson",
        userRole: "helper",
        userPointsTotal: 40,
      },
    ];
    const { container, rerender } = render(
      <RotationBoard
        householdName="Brady"
        users={users}
        slates={slates}
        showPoints={false}
        onSave={onSave}
        onSlatesChange={(next) => {
          slates = next;
          rerender(
            <RotationBoard
              householdName="Brady"
              users={users}
              slates={slates}
              showPoints={false}
              onSave={onSave}
              onSlatesChange={() => {}}
            />,
          );
        }}
      />,
    );

    expect(screen.getByText("Helpers")).toBeInTheDocument();
    expect(screen.getAllByText("Alice Nelson").length).toBeGreaterThanOrEqual(2);
    expect(document.body.textContent).not.toContain("40 pts");
    expect(screen.getByRole("button", { name: "Move up" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move down" })).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('viewBox="0 24"');

    // Remove the last assignment -> Save Rotations stays enabled and passes removedIds
    fireEvent.click(screen.getByRole("button", { name: "Remove assignment" }));
    const saveBtn = screen.getByRole("button", { name: /Save Rotations/i });
    expect(saveBtn).not.toBeDisabled();
    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith([], ["r-1"]);
    });
  });

  it("HouseholdPage redirects signed-out users, renders 5 tabs, switches theme via PUT, shows Helper label + ConfirmDialog on role change, and PointsSettingsSection collapses fees", async () => {
    mockNav.pathname = "/household";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return { ok: true, json: async () => ({ authenticated: false }) };
        }
        return { ok: false, status: 401, json: async () => ({}) };
      }),
    );

    render(<HouseholdPage />);
    await waitFor(() => {
      expect(window.location.href).toBe("/auth/signin");
    });

    cleanup();
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/auth/me") {
        return {
          ok: true,
          json: async () => ({
            authenticated: true,
            user: { id: "u-mike", email: "mike@brady.bunch", name: "Mike", role: "parent" },
            householdId: "hh-1",
            householdTheme: "coral",
            canAuthor: true,
            pointsEnabled: true,
          }),
        };
      }
      if (u.startsWith("/api/household?")) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            household: {
              id: "hh-1",
              name: "Brady Bunch",
              slug: "brady",
              timezone: "America/Los_Angeles",
              week_start_day: 0,
              theme: "coral",
              restricted_board_scope: "own",
            },
          }),
        };
      }
      if (u.startsWith("/api/household/hh-1") && init?.method === "PUT") {
        return { ok: true, json: async () => ({ id: "hh-1", name: "Brady Bunch", theme: "teal" }) };
      }
      if (u.startsWith("/api/users") && (!init?.method || init.method === "GET")) {
        return {
          ok: true,
          json: async () => ({
            users: [
              { id: "u-mike", name: "Mike", email: "mike@brady.bunch", role: "parent", pointsTotal: 10 },
              { id: "u-alice", name: "Alice", email: "alice@brady.bunch", role: "helper", pointsTotal: 5 },
            ],
          }),
        };
      }
      if (u === "/api/users" && init?.method === "PUT") {
        return { ok: true, json: async () => ({ ok: true }) };
      }
      if (u.startsWith("/api/tags")) return { ok: true, json: async () => [] };
      if (u.startsWith("/api/household/join")) return { ok: true, json: async () => ({ invites: [] }) };
      if (u.startsWith("/api/household/devices")) return { ok: true, json: async () => ({ devices: [] }) };
      if (u.startsWith("/api/household/links")) return { ok: true, json: async () => ({ links: [] }) };
      return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<HouseholdPage />);
    for (const tabLabel of ["General & Theme", "Members & PINs", "Tags", "Points & Seasons", "Tablets & Links"]) {
      expect(await screen.findByRole("tab", { name: tabLabel })).toBeInTheDocument();
    }

    // Theme swatch PUT
    fireEvent.click(screen.getByRole("button", { name: "Teal" }));
    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes("/api/household/hh-1") && init?.method === "PUT",
      );
      expect(putCall).toBeTruthy();
      expect(JSON.parse(String(putCall![1].body))).toEqual({ theme: "teal" });
    });

    // Members tab: Helper label + ConfirmDialog on role change
    fireEvent.click(screen.getByRole("tab", { name: "Members & PINs" }));
    expect(await screen.findByText("Alice")).toBeInTheDocument();
    expect(screen.getAllByText("Helper").some((el) => el.tagName !== "OPTION")).toBe(true);

    const aliceRole = screen.getByLabelText("Role for Alice");
    expect(aliceRole).toHaveValue("helper");
    fireEvent.change(aliceRole, { target: { value: "child" } });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u, init]) => u === "/api/users" && init?.method === "PUT")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /Change role|Confirm/i }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([u, init]) => u === "/api/users" && init?.method === "PUT")).toBe(true);
    });

    // PointsSettingsSection progressive disclosure
    cleanup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          pointsEnabled: true,
          leaderboardEnabled: true,
          feesEnabled: false,
          penaltiesEnabled: false,
          boostEnabled: false,
          negativeBalanceEnabled: false,
          negativeFromUndos: false,
          negativeFromLost: false,
          uncompletionPenaltyEnabled: false,
          fullForgivenessEnabled: false,
          awardsEnabled: false,
          unicornEnabled: false,
          couponsEnabled: false,
          assignmentFeePct: 10,
          verificationFeePct: 5,
          lossPenaltyPct: 50,
          uncompletionWorkerPenaltyPct: 25,
          falseVerificationPenaltyPct: 25,
          selfAssignLossExtraPoints: 5,
          seasonLengthWeeks: 2,
        }),
      }),
    );

    render(<PointsSettingsSection householdId="hh-1" canAuthor />);
    const feesSwitch = await screen.findByRole("switch", { name: /Charge fees/i });
    expect(feesSwitch).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("switch", { name: /Full forgiveness/i })).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByLabelText(/Assignment fee/i)).not.toBeInTheDocument();
    fireEvent.click(feesSwitch);
    expect(feesSwitch).toHaveAttribute("aria-checked", "true");
    expect(await screen.findByLabelText(/Assignment fee/i)).toBeInTheDocument();
  });
});
