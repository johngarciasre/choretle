// @vitest-environment happy-dom
/**
 * Render test for /notifications: the inbox page must mark an item read on click
 * just like the bell does, then navigate to its target.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/notifications",
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/hooks/use-auth-redirect", () => ({
  useAuthRedirect: () => true,
}));

import NotificationsPage from "@/app/notifications/page";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const ITEM = {
  id: "notif-1",
  type: "job_auto_approved",
  title: "Chore approved",
  body: "Take out the trash was approved",
  href: "/jobs/job-1",
  createdAt: "2026-12-23T00:00:00.000Z",
  readAt: null,
};

describe("NotificationsPage", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    push.mockReset();
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/notifications") && (!init?.method || init.method === "GET")) {
        return jsonResponse({ notifications: [ITEM], unreadCount: 1 });
      }
      if (url === "/api/notifications" && init?.method === "POST") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "unexpected request" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("marks an item read on click and navigates to it", async () => {
    render(<NotificationsPage />);
    await waitFor(() => expect(screen.getByText("Chore approved")).toBeTruthy());

    fireEvent.click(screen.getByText("Chore approved"));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/jobs/job-1"));
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post).toBeTruthy();
    expect(JSON.parse(String((post![1] as RequestInit).body))).toEqual({ ids: ["notif-1"] });
  });
});
