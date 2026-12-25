// @vitest-environment happy-dom
/**
 * Render test for the household access panel: adding a member and tapping a
 * four-picture PIN. This is the UI caller of POST /api/household/members/[id]/pin.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HouseholdAccessPanel } from "@/components/HouseholdAccessPanel";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const MEMBERS = [{ id: "kid-1", name: "Emma", role: "child" }];

describe("HouseholdAccessPanel", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/household/devices" && (!init?.method || init.method === "GET")) {
        return jsonResponse({ devices: [] });
      }
      if (url === "/api/household/links" && (!init?.method || init.method === "GET")) {
        return jsonResponse({ links: [] });
      }
      if (url === "/api/household/members" && init?.method === "POST") {
        return jsonResponse({ user: { id: "kid-2", name: "Sam", role: "child" } });
      }
      if (url === "/api/household/members/kid-1/pin" && init?.method === "POST") {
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

  it("loads devices and links, then adds a member", async () => {
    const onChanged = vi.fn();
    render(<HouseholdAccessPanel householdId="h1" members={MEMBERS} onChanged={onChanged} />);

    await waitFor(() => {
      expect(screen.getByText("No devices yet")).toBeTruthy();
      expect(screen.getByText("No links yet.")).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("Emma"), { target: { value: "Sam" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(screen.getByText("Sam can now be added with a picture code.")).toBeTruthy();
    });
    expect(onChanged).toHaveBeenCalledTimes(1);

    const call = fetchMock.mock.calls.find(([url]) => String(url) === "/api/household/members");
    expect(call).toBeTruthy();
    expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({
      name: "Sam",
      role: "child",
    });
  });

  it("taps four emoji and saves the child's PIN", async () => {
    render(<HouseholdAccessPanel householdId="h1" members={MEMBERS} />);
    await waitFor(() => expect(screen.getByText("No devices yet")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /Emma/ }));
    expect(screen.getByRole("dialog", { name: "Set a picture code for Emma" })).toBeTruthy();

    for (const label of ["Smiling face", "Rocket", "Star", "Cat"]) {
      fireEvent.click(screen.getByRole("button", { name: label }));
    }

    await waitFor(() => {
      expect(screen.getByText("Picture code saved.")).toBeTruthy();
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    const call = fetchMock.mock.calls.find(([url]) => String(url) === "/api/household/members/kid-1/pin");
    expect(call).toBeTruthy();
    expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({
      pin: ["smile", "rocket", "star", "cat"],
    });
  });

  it("shows a server error from the PIN save instead of closing the dialog", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/household/devices") return jsonResponse({ devices: [] });
      if (url === "/api/household/links") return jsonResponse({ links: [] });
      if (url === "/api/household/members/kid-1/pin" && init?.method === "POST") {
        return jsonResponse({ error: "That is not the current PIN" }, 403);
      }
      return jsonResponse({}, 404);
    });

    render(<HouseholdAccessPanel householdId="h1" members={MEMBERS} />);
    await waitFor(() => expect(screen.getByText("No devices yet")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /Emma/ }));
    for (const label of ["Smiling face", "Rocket", "Star", "Cat"]) {
      fireEvent.click(screen.getByRole("button", { name: label }));
    }

    await waitFor(() => {
      expect(screen.getByText("That is not the current PIN")).toBeTruthy();
    });
    // The dialog stays open so the parent can try again.
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("supports Backspace and Clear on the 10-emoji phone keypad before saving", async () => {
    render(<HouseholdAccessPanel householdId="h1" members={MEMBERS} />);
    await waitFor(() => expect(screen.getByText("No devices yet")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /Emma/ }));
    const keypad = screen.getByTestId("pin-keypad");
    expect(keypad.querySelectorAll("button")).toHaveLength(12);

    fireEvent.click(screen.getByRole("button", { name: "Smiling face" }));
    fireEvent.click(screen.getByRole("button", { name: "Dog" }));
    fireEvent.click(screen.getByRole("button", { name: "Backspace" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    for (const label of ["Smiling face", "Rocket", "Star", "Cat"]) {
      fireEvent.click(screen.getByRole("button", { name: label }));
    }

    await waitFor(() => {
      expect(screen.getByText("Picture code saved.")).toBeTruthy();
    });
    const call = fetchMock.mock.calls.find(([url]) => String(url) === "/api/household/members/kid-1/pin");
    expect(call).toBeTruthy();
    expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({
      pin: ["smile", "rocket", "star", "cat"],
    });
  });
});
