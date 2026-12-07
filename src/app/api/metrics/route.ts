/**
 * `GET /api/metrics` — Prometheus exposition (P3, O6/O8).
 *
 * Public by design: it carries only counters/histograms/gauges, never ids or
 * query strings. Authn/authz happens at the ingress (O8). `nodejs` runtime and
 * `force-dynamic` because the registry is a process-local living object, not a
 * build-time artifact.
 */
import { metricsContentType, renderMetrics, withRoute } from "@/lib/metrics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function GET(): Promise<Response> {
  const body = await renderMetrics();
  return new Response(body, {
    status: 200,
    headers: { "content-type": metricsContentType() },
  });
}

const GET_impl = withRoute("GET /api/metrics", GET);
export { GET_impl as GET };
