import { NextResponse } from "next/server";

/** The correlation id written by middleware, forwarded to handlers, echoed back. */
export const REQUEST_ID_HEADER = "x-request-id";

/**
 * Mint a fresh `x-request-id` and make it travel both ways:
 *
 *   1. stamp it on a copy of the inbound request headers, which
 *      `NextResponse.next({ request })` forwards to the route handler;
 *   2. echo it on the response the client sees.
 *
 * An inbound client-supplied value is never trusted — it is overwritten. The id
 * comes from the edge-safe global `crypto.randomUUID()`.
 *
 * The response is built by `makeResponse` so the two callers that forward extra
 * headers (passthrough, authenticated) and the redirect branches can all share
 * one mint/echo path.
 */
export function withRequestId(
  request: { headers: Headers },
  makeResponse: (requestHeaders: Headers) => NextResponse,
): NextResponse {
  const requestId = crypto.randomUUID();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);

  const response = makeResponse(requestHeaders);
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}
