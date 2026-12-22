// @vitest-environment happy-dom
/**
 * Render test for the inbox bell: unread badge, dropdown, optimistic read
 * marking, and navigation to the notification target.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NotificationsBell } from "@/components/ui/NotificationsBell";

const { mockPush } = vi.hoisted(() => ({ mockPush: vi.fn() }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: mockPush }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("NotificationsBell", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockPush.mockReset();
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/notifications") && (!init?.method || init.method === "GET")) {
        return jsonResponse({
          unreadCount: 2,
          notifications: [
            {
              id: "n1",
              type: "job_auto_approved",
              title: "Chore approved",
              body: "Dishes was auto-approved.",
              href: "/jobs/job-1",
              createdAt: new Date().toISOString(),
              readAt: null,
            },
          ],
        });
      }
      if (url === "/api/notifications" && init?.method === "POST") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders the unread count, opens the list, and marks an item read on click", async () => {
    render(<NotificationsBell />);

    const bell = await screen.findByRole("button", { name: "Notifications" });
    await waitFor(() => expect(bell.textContent).toContain("2"));

    fireEvent.click(bell);
    expect(screen.getByText("Chore approved")).toBeTruthy();
    expect(screen.getByText("Dishes was auto-approved.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Chore approved/ }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url, init]) => {
        return String(url) === "/api/notifications" && (init as RequestInit | undefined)?.method === "POST";
      })).toBe(true);
      expect(mockPush).toHaveBeenCalledWith("/jobs/job-1");
    });

    const post = fetchMock.mock.calls.find(
      ([url, init]) => String(url) === "/api/notifications" && (init as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((post![1] as RequestInit).body))).toEqual({ ids: ["n1"] });
  });

  it("renders nothing when the inbox request is not authorized", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "Authentication required" }, 401));
    render(<NotificationsBell />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Notifications" })).toBeNull();
  });
});
