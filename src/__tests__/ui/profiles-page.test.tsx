// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import ProfilesPage from "@/app/profiles/page";
import { PICKER_NOTICE_KEY } from "@/lib/picker-notice";
import { PIN_EMOJI } from "@/lib/pin-emoji";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const PROFILES = [
  { id: "kid-1", name: "Bobby", avatarUrl: null },
  { id: "kid-2", name: "Cindy", avatarUrl: null },
];

describe("ProfilesPage", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    window.sessionStorage.clear();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "http://localhost/profiles", reload: vi.fn() },
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  function stubBaseFetch(overrides?: {
    me?: () => Response | Promise<Response>;
    kid?: (body: unknown) => Response | Promise<Response>;
    signout?: () => Response | Promise<Response>;
  }) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/auth/profiles") {
        return jsonResponse({ household: { id: "hh-1", name: "Brady" }, profiles: PROFILES });
      }
      if (url === "/api/kiosk/leaderboard") {
        return jsonResponse({ household: { name: "Brady" }, enabled: false, members: [] });
      }
      if (url === "/api/auth/me") {
        return overrides?.me ? overrides.me() : jsonResponse({ authenticated: false });
      }
      if (url === "/api/auth/kid" && init?.method === "POST") {
        const body = init.body ? JSON.parse(String(init.body)) : {};
        return overrides?.kid ? overrides.kid(body) : jsonResponse({ ok: true });
      }
      if (url === "/api/auth/signout" && init?.method === "POST") {
        return overrides?.signout ? overrides.signout() : jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "unexpected" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("renders a 10-emoji phone keypad with Backspace and Clear in the bottom row", async () => {
    stubBaseFetch();
    render(<ProfilesPage />);

    fireEvent.click(await screen.findByRole("button", { name: /Bobby/ }));

    const keypad = screen.getByTestId("pin-keypad");
    const buttons = within(keypad).getAllByRole("button");
    expect(buttons).toHaveLength(12);
    expect(keypad.className).toContain("grid-cols-3");
    expect(buttons[9]).toHaveAttribute("aria-label", "Backspace");
    expect(buttons[10]).toHaveAttribute("aria-label", PIN_EMOJI[9].label);
    expect(buttons[11]).toHaveAttribute("aria-label", "Clear");

    // Duplicate footer Clear button is gone; Back stays.
    expect(screen.getAllByRole("button", { name: "Clear" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();

    const backspace = within(keypad).getByRole("button", { name: "Backspace" });
    const clear = within(keypad).getByRole("button", { name: "Clear" });
    expect(backspace).toBeDisabled();
    expect(clear).toBeDisabled();

    const slotGroup = screen.getByLabelText(/Entered picture code/i);
    fireEvent.click(within(keypad).getByRole("button", { name: "Smiling face" }));
    fireEvent.click(within(keypad).getByRole("button", { name: "Star" }));
    expect(slotGroup).toHaveAttribute("data-filled", "2");
    expect(screen.getAllByText("●")).toHaveLength(2);
    expect(backspace).toBeEnabled();
    expect(clear).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Show pictures" }));
    expect(within(slotGroup).getByText("😊")).toBeInTheDocument();
    expect(within(slotGroup).getByText("⭐")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide pictures" }));
    expect(screen.getAllByText("●")).toHaveLength(2);

    fireEvent.click(backspace);
    expect(slotGroup).toHaveAttribute("data-filled", "1");
    expect(screen.getAllByText("●")).toHaveLength(1);

    fireEvent.click(clear);
    expect(slotGroup).toHaveAttribute("data-filled", "0");
    expect(backspace).toBeDisabled();
    expect(clear).toBeDisabled();
  });

  it("blurs and locks the keypad with a loud confirmation when a PIN is accepted", async () => {
    const fetchMock = stubBaseFetch({
      kid: () => jsonResponse({ ok: true, kind: "kid" }),
    });
    render(<ProfilesPage />);

    fireEvent.click(await screen.findByRole("button", { name: /Bobby/ }));
    const keypad = screen.getByTestId("pin-keypad");

    for (const label of ["Smiling face", "Star", "Cat", "Rocket"]) {
      fireEvent.click(within(keypad).getByRole("button", { name: label }));
    }

    await waitFor(() => {
      expect(keypad).toHaveAttribute("data-blurred", "true");
    });
    expect(keypad.className).toContain("blur-sm");
    expect(screen.getByText("Welcome, Bobby!")).toBeInTheDocument();
    expect(screen.getByText("Opening your chores…")).toBeInTheDocument();
    for (const button of within(keypad).getAllByRole("button")) {
      expect(button).toBeDisabled();
    }
    expect(window.location.href).toBe("/jobs");

    const kidCall = fetchMock.mock.calls.find(([url]) => String(url) === "/api/auth/kid");
    expect(kidCall).toBeTruthy();
    expect(JSON.parse(String((kidCall![1] as RequestInit).body))).toEqual({
      userId: "kid-1",
      pin: ["smile", "star", "cat", "rocket"],
    });
  });

  it("keeps the keypad unblurred and clears the PIN on a failed login attempt", async () => {
    stubBaseFetch({
      kid: () => jsonResponse({ error: "That is not the right picture code" }, 401),
    });
    render(<ProfilesPage />);

    fireEvent.click(await screen.findByRole("button", { name: /Bobby/ }));
    const keypad = screen.getByTestId("pin-keypad");

    for (const label of ["Smiling face", "Star", "Cat", "Rocket"]) {
      fireEvent.click(within(keypad).getByRole("button", { name: label }));
    }

    expect(await screen.findByText("That is not the right picture code")).toBeInTheDocument();
    expect(keypad).toHaveAttribute("data-blurred", "false");
    expect(keypad.className).not.toContain("blur-sm");
    expect(within(keypad).getByRole("button", { name: "Backspace" })).toBeDisabled();
  });

  it("displays and consumes a signed_out notice from sessionStorage", async () => {
    window.sessionStorage.setItem(
      PICKER_NOTICE_KEY,
      JSON.stringify({ kind: "signed_out", name: "Bobby" }),
    );
    stubBaseFetch();

    render(<ProfilesPage />);
    expect(await screen.findByText("Bobby signed out")).toBeInTheDocument();
    expect(screen.getByText("Tap a profile below to sign in.")).toBeInTheDocument();
    expect(window.sessionStorage.getItem(PICKER_NOTICE_KEY)).toBeNull();

    // Tapping a profile clears the banner.
    fireEvent.click(await screen.findByRole("button", { name: /Cindy/ }));
    expect(screen.queryByText("Bobby signed out")).not.toBeInTheDocument();
  });

  it("displays a timeout notice from sessionStorage and allows dismissing it", async () => {
    window.sessionStorage.setItem(PICKER_NOTICE_KEY, JSON.stringify({ kind: "timeout" }));
    stubBaseFetch();

    render(<ProfilesPage />);
    expect(await screen.findByText("Signed out after inactivity")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(screen.queryByText("Signed out after inactivity")).not.toBeInTheDocument();
  });

  it("shows an active PIN session bar and loudly signs out from /profiles", async () => {
    const fetchMock = stubBaseFetch({
      me: () =>
        jsonResponse({
          authenticated: true,
          kind: "kid",
          user: { id: "kid-1", name: "Bobby" },
        }),
    });
    render(<ProfilesPage />);

    expect(await screen.findByText("Signed in as Bobby")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to chores" })).toHaveAttribute("href", "/jobs");

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByText("Bobby signed out")).toBeInTheDocument();
    expect(screen.queryByText("Signed in as Bobby")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/signout",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ type: "local" }),
      }),
    );
  });

  it("renders enlarged emoji PIN keys for the shared-tablet picker", async () => {
    stubBaseFetch();
    render(<ProfilesPage />);

    fireEvent.click(await screen.findByRole("button", { name: /Bobby/ }));

    const keypad = screen.getByTestId("pin-keypad");
    for (const entry of PIN_EMOJI) {
      const button = within(keypad).getByRole("button", { name: entry.label });
      expect(button).toHaveClass("text-4xl", "leading-none", "sm:text-5xl");
      expect(button).not.toHaveClass("text-3xl");
    }
  });
});
