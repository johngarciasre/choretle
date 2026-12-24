/**
 * A summary of an auth response that is safe to log (O3).
 *
 * The response body carries `email`, `userId` and `householdId`; none of those
 * may reach a client log line. The page still needs to know whether the call
 * succeeded and where to redirect, so this keeps only non-identifying facts.
 */
export interface AuthResponseSummary {
  ok: boolean;
  status: number;
  role: string | null;
  hasHousehold: boolean;
  hasError: boolean;
}

export function summarizeAuthResponse(status: number, data: unknown): AuthResponseSummary {
  const body = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  return {
    ok: status >= 200 && status < 300,
    status,
    role: typeof body.role === "string" ? body.role : null,
    hasHousehold: typeof body.householdId === "string" && body.householdId.length > 0,
    hasError: typeof body.error === "string",
  };
}
