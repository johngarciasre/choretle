import { describe, it, expect } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { withRequestId } from "./requestId";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function forgetForwarding(request: NextRequest): NextResponse {
  return withRequestId(request, (requestHeaders) =>
    NextResponse.next({ request: { headers: requestHeaders } }),
  );
}

describe("withRequestId", () => {
  it("mints a UUID, forwards it to the handler and echoes it on the response", () => {
    const request = new NextRequest("http://localhost/api/tasks");
    const response = forgetForwarding(request);

    const echoed = response.headers.get("x-request-id");
    const forwarded = response.headers.get("x-middleware-request-x-request-id");

    expect(echoed).toMatch(UUID);
    expect(forwarded).toBe(echoed);
  });

  it("overwrites a client-supplied x-request-id instead of trusting it", () => {
    const request = new NextRequest("http://localhost/api/tasks", {
      headers: { "x-request-id": "client-forged-id" },
    });
    const response = forgetForwarding(request);

    expect(response.headers.get("x-request-id")).not.toBe("client-forged-id");
    expect(response.headers.get("x-request-id")).toMatch(UUID);
    expect(response.headers.get("x-middleware-request-x-request-id")).not.toBe("client-forged-id");
  });

  it("echoes a distinct id on each call", () => {
    const first = forgetForwarding(new NextRequest("http://localhost/api/tasks"));
    const second = forgetForwarding(new NextRequest("http://localhost/api/tasks"));

    expect(first.headers.get("x-request-id")).not.toBe(second.headers.get("x-request-id"));
  });

  it("echoes the id on a redirect response", () => {
    const request = new NextRequest("http://localhost/dashboard");
    const response = withRequestId(request, () =>
      NextResponse.redirect(new URL("/auth/signin", request.url)),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("x-request-id")).toMatch(UUID);
  });
});
