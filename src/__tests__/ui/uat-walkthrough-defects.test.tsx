// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const mockPush = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useParams: () => ({}),
  useRouter: () => ({ push: mockPush, replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/hooks/use-auth-redirect", () => ({
  useAuthRedirect: () => true,
}));

const mockSessionState = {
  session: {
    authenticated: true,
    kind: "adult" as const,
    householdId: "hh-1",
    canAuthor: false,
    pointsEnabled: true,
    user: { id: "u-helper", name: "Alice Helper", email: "alice@example.com" },
  },
  loading: false,
  refreshSession: vi.fn(),
};

vi.mock("@/components/AuthSessionProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/AuthSessionProvider")>();
  return {
    ...actual,
    useAuthSession: () => mockSessionState,
  };
});

import NewTaskPage from "@/app/tasks/new/page";
import HouseholdPage from "@/app/household/HouseholdPage";
import SlatesPage from "@/app/slates/page";
import KanbanBoard from "@/components/KanbanBoard";
import { formatDate } from "@/app/dashboard/page";
import { ToastProvider } from "@/components/ui";

function renderWithToast(ui: React.ReactElement) {
  return render(<ToastProvider>{ui}</ToastProvider>);
}

describe("UAT walkthrough defect fixes (UI)", () => {
  beforeEach(() => {
    mockPush.mockReset();
    mockSessionState.session = {
      authenticated: true,
      kind: "adult",
      householdId: "hh-1",
      canAuthor: false,
      pointsEnabled: true,
      user: { id: "u-helper", name: "Alice Helper", email: "alice@example.com" },
    };
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders Require verification switch and step=1 on /tasks/new, sending verifyRequired: true", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/auth/me")) {
        return new Response(JSON.stringify({ authenticated: true, householdId: "hh-1", canAuthor: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/tags")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/tasks") && init?.method === "POST") {
        return new Response(JSON.stringify({ id: "task-new-1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    renderWithToast(<NewTaskPage />);

    const nameInput = await screen.findByLabelText(/Task Name/i);
    const pointsInput = screen.getByLabelText(/Points/i);
    expect(pointsInput).toHaveAttribute("step", "1");

    const verifySwitch = screen.getByRole("switch", { name: /Require verification on completion/i });
    expect(verifySwitch).toHaveAttribute("aria-checked", "false");

    fireEvent.change(nameInput, { target: { value: "Mow lawn" } });
    fireEvent.click(verifySwitch);
    expect(verifySwitch).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("button", { name: /Create Task/i }));

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([url, init]) => String(url).includes("/api/tasks") && init?.method === "POST",
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse(String(postCall![1]?.body ?? "{}"));
      expect(body.verifyRequired).toBe(true);
    });
  });

  it("does not fetch /api/household/join when canAuthor is false on HouseholdPage", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/household/join")) {
        return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
      }
      if (url.includes("/api/household?")) {
        return new Response(
          JSON.stringify({
            household: {
              id: "hh-1",
              name: "Brady",
              slug: "brady",
              timezone: "America/New_York",
              weekStartDay: 0,
              theme: "plum",
              restrictedBoardScope: "own",
              createdAt: "2026-01-01T00:00:00Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/users")) {
        return new Response(JSON.stringify({ users: [] }), { status: 200 });
      }
      if (url.includes("/api/tags")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    renderWithToast(<HouseholdPage />);
    await screen.findByRole("heading", { name: "Brady" });

    const joinCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/household/join"));
    expect(joinCalls).toHaveLength(0);
  });

  it("hides Configure Tasks & Tags button on SlatesPage when canAuthor is false", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/auth/me")) {
        return new Response(JSON.stringify({ authenticated: true, householdId: "hh-1", canAuthor: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/slates")) {
        return new Response(
          JSON.stringify([
            {
              id: "s-1",
              name: "Daily Chores",
              frequency: "daily",
              interval: 1,
              assignmentMode: "rotate",
              isActive: true,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/tags")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/api/tasks")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    renderWithToast(<SlatesPage />);
    await screen.findByText("Daily Chores");
    expect(screen.queryByRole("button", { name: /Configure Tasks & Tags/i })).not.toBeInTheDocument();
  });

  it("makes peer cards read-only on KanbanBoard for restricted sessions", () => {
    renderWithToast(
      <KanbanBoard
        isRestricted
        currentUserId="kid-1"
        jobs={[
          {
            id: "job-own",
            name: "My Own Chore",
            description: null,
            points: 5,
            status: "todo",
            due_date: null,
            slate_name: "Daily",
            assigned_to: "kid-1",
            assignee_name: "Bobby",
          },
          {
            id: "job-peer",
            name: "Peer Chore",
            description: null,
            points: 10,
            status: "todo",
            due_date: null,
            slate_name: "Daily",
            assigned_to: "kid-2",
            assignee_name: "Greg",
          },
        ]}
      />,
    );

    const ownLink = screen.getByRole("link", { name: "My Own Chore" });
    const ownCard = ownLink.closest("[draggable]")!;
    expect(ownCard).toHaveAttribute("draggable", "true");
    expect(ownCard).toHaveTextContent("Start");

    const peerLink = screen.getByRole("link", { name: "Peer Chore" });
    const peerCard = peerLink.closest("[draggable]")!;
    expect(peerCard).toHaveAttribute("draggable", "false");
    expect(peerCard).not.toHaveTextContent("Start");
    expect(peerCard).toHaveTextContent("Greg");
  });

  it("formats UTC-midnight list start_date without shifting to the prior day west of UTC", () => {
    expect(formatDate("2026-12-28T00:00:00.000Z")).toMatch(/Dec 28/);
  });
});
