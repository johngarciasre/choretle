import { error as logError } from "./logger.server";

/**
 * O4's one error funnel. A route catch site calls this instead of logging a raw
 * error object: it stamps the request id and route, then applies the O3
 * sanitizer so a pg `unique_violation`'s `detail`/`hint`/`where` (which can
 * carry an id) never reaches a log line.
 *
 * `route` is required, and is the caller's frozen label (e.g.
 * `POST /api/jobs/[jobId]`), never a raw pathname — dynamic segments and query
 * strings must not leak.
 */

type HeaderBag =
  | { get: (name: string) => string | null }
  | Record<string, string | string[] | undefined>;

export interface RequestLike {
  headers?: HeaderBag;
}

export interface SanitizedError {
  name: string;
  message: string;
  stack?: string;
  code?: string;
}

const REQUEST_ID_HEADER = "x-request-id";

function readHeader(headers: HeaderBag | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as { get?: unknown }).get === "function") {
    return (headers as { get: (name: string) => string | null }).get(name) ?? undefined;
  }
  const bag = headers as Record<string, string | string[] | undefined>;
  const value = bag[name] ?? bag[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/** Keep only the fields that cannot carry an id: `name`, `message`, `stack`, pg `code`. */
export function sanitizeError(err: unknown): SanitizedError {
  const source = err as { name?: unknown; message?: unknown; stack?: unknown; code?: unknown } | null;
  const sanitized: SanitizedError = {
    name: err instanceof Error ? err.name : typeof err,
    message: err instanceof Error ? err.message : String(err),
  };
  if (err instanceof Error && err.stack) sanitized.stack = err.stack;
  if (source && typeof source.code === "string") sanitized.code = source.code;
  return sanitized;
}

export function logRequestError(
  request: RequestLike | undefined,
  err: unknown,
  msg: string,
  route: string,
  extra?: Record<string, unknown>,
): void {
  const payload: Record<string, unknown> = {};

  const requestId = readHeader(request?.headers, REQUEST_ID_HEADER);
  if (requestId) payload.requestId = requestId;

  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined) payload[key] = value;
    }
  }

  payload.route = route;
  payload.err = sanitizeError(err);

  logError(payload, msg);
}
