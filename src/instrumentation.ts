/**
 * Startup wiring for observability and the scheduler.
 *
 * Keep `import("./instrumentation.node")` directly inside the
 * `process.env.NEXT_RUNTIME === "nodejs"` branches so Turbopack excludes the
 * Node-only module graph (scheduler, db, pino, metrics, OTel) from the Edge
 * Instrumentation bundle.
 */

import type { Instrumentation } from "next";

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerNode } = await import("./instrumentation.node");
    await registerNode();
  }
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { onRequestErrorNode } = await import("./instrumentation.node");
    await onRequestErrorNode(err, request, context);
  }
};
