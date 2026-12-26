// @vitest-environment happy-dom
/**
 * Render tests for the shared-tablet picker and kiosk idle warning:
 * - #16: 10-emoji phone keypad with Backspace and Clear
 * - #17: keypad blurs and shows a welcome status when a PIN is accepted
 * - #18: IdleGuard copy references the "Stay logged in" button
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ProfilesPage from "@/app/profiles/page";
import { IdleGuard } from "@/components/IdleGuard";
import { PIN_KEYPAD_EMOJI } from "@/lib/pin-emoji";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ProfilesPage phone keypad and PIN acceptance", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/auth/profiles") {
        return jsonResponse({
          household: { name: "Test Home" },
          profiles: [{ id: "kid-1", name: "Emma", avatarUrl: null }],
        });
      }
      if (url === "/api/kiosk/leaderboard") {
        return jsonResponse({ household: { name: "Test Home" }, enabled: false, members: [] });
      }
      if (url === "/api/auth/kid" && init?.method === "POST") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(window, "location", {
      value: { href: "http://localhost:3000/profiles" },
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows 10 emoji keys with Backspace and Clear, and supports backspace/clear", async () => {
    render(<ProfilesPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: /Emma/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Emma/ }));

    expect(PIN_KEYPAD_EMOJI).toHaveLength(10);
    const keypad = screen.getByTestId("pin-keypad");
    expect(keypad.querySelectorAll("button")).toHaveLength(12);
    expect(screen.getByRole("button", { name: "Backspace" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: PIN_KEYPAD_EMOJI[0].label }));
    fireEvent.click(screen.getByRole("button", { name: PIN_KEYPAD_EMOJI[1].label }));
    fireEvent.click(screen.getByRole("button", { name: "Backspace" }));
    fireEvent.click(screen.getByRole("button", { name: PIN_KEYPAD_EMOJI[2].label }));
    fireEvent.click(screen.getByRole("button", { name: PIN_KEYPAD_EMOJI[3].label }));
    fireEvent.click(screen.getByRole("button", { name: PIN_KEYPAD_EMOJI[4].label }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => String(url) === "/api/auth/kid");
      expect(call).toBeTruthy();
      expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({
        userId: "kid-1",
        pin: [
          PIN_KEYPAD_EMOJI[0].id,
          PIN_KEYPAD_EMOJI[2].id,
          PIN_KEYPAD_EMOJI[3].id,
          PIN_KEYPAD_EMOJI[4].id,
        ],
      });
    });

    // Clear resets a partial entry without submitting.
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect((screen.getByRole("button", { name: "Backspace" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("blurs the keypad and shows a welcome message when the PIN is accepted", async () => {
    render(<ProfilesPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: /Emma/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Emma/ }));

    for (const i of [0, 1, 2, 3]) {
      fireEvent.click(screen.getByRole("button", { name: PIN_KEYPAD_EMOJI[i].label }));
    }

    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("Welcome, Emma!");
    });
    expect(screen.getByTestId("pin-keypad").className).toContain("blur-sm");
    expect((screen.getByRole("button", { name: PIN_KEYPAD_EMOJI[0].label }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("IdleGuard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/auth/me") return jsonResponse({ kind: "kid" });
        return jsonResponse({ ok: true });
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows Stay logged in copy and button after 4 idle minutes", async () => {
    render(<IdleGuard />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(4 * 60 * 1000 + 1000);
    });

    expect(screen.getByText(/Stay logged in.*to keep going/i)).toBeTruthy();
    const button = screen.getByRole("button", { name: "Stay logged in" });
    expect(button).toBeTruthy();

    fireEvent.click(button);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
