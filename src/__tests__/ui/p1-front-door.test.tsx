// @vitest-environment happy-dom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

import LandingPage from "@/app/page";
import SignInPage from "@/app/auth/signin/page";
import EnrollPage from "@/app/enroll/page";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";

function GuardHarness() {
  const ready = useAuthRedirect();
  return <div>{ready ? "ready" : "checking"}</div>;
}

describe("P1 Front Door (/, /auth/signin, /enroll, tablet redirect)", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        ...originalLocation,
        href: "http://localhost/",
        hash: "",
        reload: vi.fn(),
      },
    });
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  it("LandingPage renders honest copy, dual CTAs, no swap meet, and a single main landmark", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ authenticated: false }),
      }),
    );
    const { container } = render(<LandingPage />);
    expect(screen.queryByText(/swap meet/i)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Picture PINs/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Get Started/i })).toHaveAttribute("href", "/auth/signin");
    expect(screen.getByRole("link", { name: /Shared Tablet Picker/i })).toHaveAttribute("href", "/profiles");
    expect(container.querySelectorAll("main")).toHaveLength(1);
  });

  it("SignInPage exposes visible labels, clears saved email when unchecked, uses role=alert, and routes by canAuthor", async () => {
    localStorage.setItem("choretle_remember_email", "true");
    localStorage.setItem("choretle_saved_email", "mike@brady.bunch");

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/auth/me") {
        return { ok: true, json: async () => ({ authenticated: false }) };
      }
      if (url === "/api/auth/signin") {
        return {
          ok: false,
          status: 401,
          json: async () => ({ error: "Wrong credentials" }),
        };
      }
      return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<SignInPage />);
    expect(container.querySelectorAll("main")).toHaveLength(1);
    expect(screen.getByLabelText("Email address")).toHaveValue("mike@brady.bunch");
    expect(screen.getByLabelText(/Password/i)).toBeInTheDocument();

    // Unchecking "Remember my email" clears stored email
    fireEvent.click(screen.getByLabelText(/Remember my email/i));
    await waitFor(() => {
      expect(localStorage.getItem("choretle_saved_email")).toBeNull();
    });

    fireEvent.change(screen.getByLabelText(/Password/i), { target: { value: "bad" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Wrong credentials");

    // Sign in as a non-author account whose role string might be anything (routes to /jobs)
    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        householdId: "hh-1",
        role: "parent",
        canAuthor: false,
      }),
    }));
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    await waitFor(() => {
      expect(window.location.href).toBe("/jobs");
    });
  });

  it("EnrollPage consumes hash code once under StrictMode with friendly label and supports manual entry when hash is empty", async () => {
    const realSetTimeout = window.setTimeout.bind(window);
    vi.spyOn(window, "setTimeout").mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 800) return 0 as unknown as ReturnType<typeof setTimeout>;
      return realSetTimeout(fn, ms, ...args);
    }) as typeof window.setTimeout);
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "http://localhost/enroll#one-time-code", hash: "#one-time-code" },
    });

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/auth/enroll/consume") {
        return { ok: true, json: async () => ({ ok: true, kind: "picker" }) };
      }
      return { ok: true, json: async () => ({ authenticated: false }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <React.StrictMode>
        <EnrollPage />
      </React.StrictMode>,
    );

    expect(await screen.findByText("This device is ready.")).toBeInTheDocument();
    const consumeCalls = fetchMock.mock.calls.filter(([url]) => url === "/api/auth/enroll/consume");
    expect(consumeCalls).toHaveLength(1);
    const body = JSON.parse(String(consumeCalls[0][1]?.body));
    expect(body.code).toBe("one-time-code");
    expect(body.label).not.toContain("Mozilla/5.0");

    // Manual code fallback when no hash fragment exists
    cleanup();
    fetchMock.mockClear();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "http://localhost/enroll", hash: "" },
    });

    render(<EnrollPage />);
    fireEvent.change(screen.getByLabelText(/Device name/i), { target: { value: "Kitchen iPad" } });
    fireEvent.change(screen.getByLabelText(/Setup code/i), { target: { value: "manual-123" } });
    fireEvent.click(screen.getByRole("button", { name: /Set up this device/i }));

    expect(await screen.findByText("This device is ready.")).toBeInTheDocument();
    const manualCalls = fetchMock.mock.calls.filter(([url]) => url === "/api/auth/enroll/consume");
    expect(manualCalls).toHaveLength(1);
    expect(JSON.parse(String(manualCalls[0][1]?.body))).toEqual({
      code: "manual-123",
      label: "Kitchen iPad",
    });
  });

  it("useAuthRedirect sends expired picker tablets to /profiles instead of /auth/signin", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          authenticated: false,
          picker: { householdId: "hh-1", householdName: "Brady" },
        }),
      }),
    );

    render(<GuardHarness />);
    await waitFor(() => {
      expect(window.location.href).toBe("/profiles");
    });
  });
});
