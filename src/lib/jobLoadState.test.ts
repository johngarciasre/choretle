import { describe, it, expect } from "vitest";
import { classifyJobLoad, jobLoadCopy } from "./jobLoadState";

describe("classifyJobLoad", () => {
  it("loads when the body came back, whatever the companion requests did", () => {
    expect(classifyJobLoad(true)).toEqual({ kind: "loaded" });
    // A usable payload wins: a failed photo request must not hide the chore.
    expect(classifyJobLoad(true, { status: 500 })).toEqual({ kind: "loaded" });
  });

  it("turns a timeout into its own state instead of loading forever", () => {
    // The regression: a request with no answer left the page on the spinner.
    expect(classifyJobLoad(false, { timedOut: true })).toEqual({ kind: "timeout" });
  });

  it("asks for sign-in on 401 and 403", () => {
    expect(classifyJobLoad(false, { status: 401 })).toEqual({ kind: "unauthorized" });
    expect(classifyJobLoad(false, { status: 403 })).toEqual({ kind: "unauthorized" });
  });

  it("says not-found only on a real 404", () => {
    expect(classifyJobLoad(false, { status: 404 })).toEqual({ kind: "not-found" });
  });

  it("names a server we could not reach as a connection problem", () => {
    expect(classifyJobLoad(false, { network: true })).toEqual({
      kind: "error",
      message: "Couldn't reach the server. Check your connection and try again.",
    });
  });

  it("falls back to a generic error for any other status", () => {
    expect(classifyJobLoad(false, { status: 500 })).toEqual({
      kind: "error",
      message: "Something went wrong loading this chore.",
    });
    // No status and no flags still produces a state, never an infinite wait.
    expect(classifyJobLoad(false)).toEqual({
      kind: "error",
      message: "Something went wrong loading this chore.",
    });
  });
});

describe("jobLoadCopy", () => {
  it("offers a retry only where retrying can help", () => {
    expect(jobLoadCopy({ kind: "timeout" }).showRetry).toBe(true);
    expect(jobLoadCopy({ kind: "error", message: "x" }).showRetry).toBe(true);
    expect(jobLoadCopy({ kind: "not-found" }).showRetry).toBe(false);
    expect(jobLoadCopy({ kind: "unauthorized" }).showRetry).toBe(false);
  });

  it("sends an expired session to sign-in, not to a 'not found' dead end", () => {
    const copy = jobLoadCopy({ kind: "unauthorized" });
    expect(copy.signIn).toBe(true);
    expect(copy.title).toBe("Please sign in again");
  });

  it("carries the outcome's message through to the user", () => {
    expect(jobLoadCopy({ kind: "error", message: "boom" }).message).toBe("boom");
  });
});
