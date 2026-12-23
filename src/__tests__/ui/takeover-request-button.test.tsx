// @vitest-environment happy-dom
/**
 * Render test for the UI caller of POST /api/jobs/[jobId]/takeover (O9).
 * A person asks to take a named owner's chore; the route creates a pending
 * proposal that the owner or a leader decides in the review queue.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TakeoverRequestButton } from "@/components/TakeoverRequestButton";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("TakeoverRequestButton", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("posts a takeover request and tells the page to refetch", async () => {
    const onRequested = vi.fn();
    render(<TakeoverRequestButton jobId="job-1" onRequested={onRequested} />);

    fireEvent.click(screen.getByRole("button", { name: "Ask to take this chore" }));

    await waitFor(() => expect(onRequested).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/jobs/job-1/takeover");
    expect(init.method).toBe("POST");
  });

  it("shows the server's refusal and refreshes the job", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: "There is already a pending takeover request for this chore." }, 409),
    );
    const onRequested = vi.fn();
    render(<TakeoverRequestButton jobId="job-1" onRequested={onRequested} />);

    fireEvent.click(screen.getByRole("button", { name: "Ask to take this chore" }));

    await waitFor(() =>
      expect(screen.getByText("There is already a pending takeover request for this chore.")).toBeTruthy(),
    );
    expect(onRequested).toHaveBeenCalledTimes(1);
  });
});
