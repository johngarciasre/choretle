// @vitest-environment happy-dom
/**
 * Render test for the leader-only board-scope control (D13). This is the UI
 * caller of PUT /api/household/[householdId] { restrictedBoardScope }.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BoardScopeControl } from "@/components/BoardScopeControl";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("BoardScopeControl", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => jsonResponse({ restrictedBoardScope: "household" }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("hides the control from someone who cannot author", () => {
    render(<BoardScopeControl householdId="h1" canAuthor={false} value="own" />);
    expect(screen.queryByLabelText("Restricted board scope")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the current scope and saves a change through the household PUT", async () => {
    const onSaved = vi.fn();
    render(<BoardScopeControl householdId="h1" canAuthor value="own" onSaved={onSaved} />);

    const select = screen.getByLabelText("Restricted board scope") as HTMLSelectElement;
    expect(select.value).toBe("own");

    fireEvent.change(select, { target: { value: "household" } });

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("household"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/household/h1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ restrictedBoardScope: "household" });
  });

  it("follows the household value when it changes after mount", () => {
    const { rerender } = render(
      <BoardScopeControl householdId="h1" canAuthor value="own" />,
    );
    const select = screen.getByLabelText("Restricted board scope") as HTMLSelectElement;
    expect(select.value).toBe("own");

    // HouseholdPage renders this control before the household fetch resolves,
    // then supplies the stored scope once it loads.
    rerender(<BoardScopeControl householdId="h1" canAuthor value="household" />);
    expect(select.value).toBe("household");
  });

  it("reports a failed save without claiming the new scope", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Parent access required" }, 403));
    render(<BoardScopeControl householdId="h1" canAuthor value="own" />);

    fireEvent.change(screen.getByLabelText("Restricted board scope"), { target: { value: "household" } });
    await waitFor(() => expect(screen.getByText("Could not save board scope.")).toBeTruthy());
  });
});
