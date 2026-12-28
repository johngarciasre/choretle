// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { IdleGuard } from "@/components/IdleGuard";
import { PICKER_NOTICE_KEY } from "@/lib/picker-notice";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

async function flushAuth() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  });
}

describe("IdleGuard", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    vi.useFakeTimers();
    window.sessionStorage.clear();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "http://localhost/jobs", reload: vi.fn() },
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  it("does not arm for adult sessions", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/auth/me") return jsonResponse({ kind: "adult" });
        return jsonResponse({});
      }),
    );

    render(<IdleGuard />);
    await flushAuth();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    });

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("shows updated copy and Stay logged in button at 4 minutes and dismisses on click", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/auth/me") return jsonResponse({ kind: "kid" });
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<IdleGuard />);
    await flushAuth();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    });

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByText("Still there?")).toBeInTheDocument();
    expect(screen.getByText("Tap anywhere to stay logged in.")).toBeInTheDocument();
    expect(screen.queryByText(/picture/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Stay logged in" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/touch",
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
  });

  it("dismisses when tapping anywhere on the window or backdrop", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/auth/me") return jsonResponse({ kind: "kid" });
        return jsonResponse({ ok: true });
      }),
    );

    render(<IdleGuard />);
    await flushAuth();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    });
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    fireEvent.pointerDown(window);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    });
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("alertdialog"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("signs out loudly at 5 minutes, records a timeout notice, and redirects to /profiles", async () => {
    let resolveSignout: ((res: Response) => void) | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input) === "/api/auth/me") return Promise.resolve(jsonResponse({ kind: "kid" }));
      if (String(input) === "/api/auth/signout") {
        return new Promise<Response>((resolve) => {
          resolveSignout = resolve;
        });
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<IdleGuard />);
    await flushAuth();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    });

    expect(screen.getByText("Signing out…")).toBeInTheDocument();
    expect(screen.getByText("Returning to the profile picker.")).toBeInTheDocument();
    expect(JSON.parse(window.sessionStorage.getItem(PICKER_NOTICE_KEY) || "null")).toEqual({
      kind: "timeout",
    });

    // Stray activity after sign-out started must not dismiss the overlay.
    fireEvent.pointerDown(window);
    expect(screen.getByText("Signing out…")).toBeInTheDocument();

    await act(async () => {
      resolveSignout?.(jsonResponse({ ok: true }));
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/signout",
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
    expect(window.location.href).toBe("/profiles");
  });
});
