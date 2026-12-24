import pino from "pino";
import { trace } from "@opentelemetry/api";

/**
 * The one server logger (O2). Lines are NDJSON on stdout in the O1 shape:
 *
 *   { "level": "info", "timestamp": "2026-12-07T08:00:00.000Z",
 *     "service": "choretle", "env": "production", "message": "..." }
 *
 * `message` is pino's `messageKey`, `level` is a string label, `timestamp` is
 * ISO-8601, and the base bindings replace pino's default `pid`/`hostname`.
 * `requestId` rides along when a caller supplies it (the error funnel does).
 *
 * No transports in production — worker threads are not sandbox-safe on every
 * deploy target. `pino-pretty` stays a dev convenience only.
 */

const SERVICE = "choretle";

export interface CreateLoggerOptions {
  /** Test seam: write to this stream instead of stdout. */
  destination?: pino.DestinationStream;
  /** Override the level (defaults to `LOG_LEVEL`, else dev `debug` / prod `info`). */
  level?: string;
  /** Override the `env` binding (defaults to Vercel/Node's env). */
  env?: string;
  /** Pretty transport (dev only by default). Ignored when a destination is given. */
  pretty?: boolean;
}

export function resolveEnv(): string {
  return process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development";
}

/** pino aborts construction on an unknown level; validate before handing it over. */
const PINO_LEVELS = new Set(["trace", "debug", "info", "warn", "error", "fatal", "silent"]);

function validLevel(level: string | undefined): string | undefined {
  return level !== undefined && PINO_LEVELS.has(level) ? level : undefined;
}

function resolveLevel(): string {
  return validLevel(process.env.LOG_LEVEL) ?? (process.env.NODE_ENV === "development" ? "debug" : "info");
}

/**
 * Build a logger with the O1 line shape. Pure and injectable: tests pass an
 * in-memory destination, so the singleton and global state stay untouched.
 */
export function createLogger(options: CreateLoggerOptions = {}): pino.Logger {
  // An invalid explicit/test level falls back to the normal default rather than
  // pino's throw → silent catch: a `LOG_LEVEL=inf0` typo must not mute prod.
  const env = options.env ?? resolveEnv();
  const level = validLevel(options.level) ?? resolveLevel();
  const pretty = options.pretty ?? process.env.NODE_ENV === "development";

  const config: pino.LoggerOptions = {
    level,
    messageKey: "message",
    base: { service: SERVICE, env },
    formatters: {
      level: (label) => ({ level: label }),
    },
    timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
    // T4: correlate every line with the active trace. Absent keys, not
    // `undefined`, when no span is active (or tracing is off).
    mixin: () => {
      try {
        const span = trace.getActiveSpan();
        if (!span) return {};
        const ctx = span.spanContext();
        return trace.isSpanContextValid(ctx) ? { traceId: ctx.traceId, spanId: ctx.spanId } : {};
      } catch {
        return {};
      }
    },
  };

  try {
    if (options.destination) return pino(config, options.destination);
    if (pretty) {
      return pino({
        ...config,
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      });
    }
    return pino(config);
  } catch {
    return pino({ level: "silent" });
  }
}

/**
 * The test suite drives real routes and the migration runner; their logs would
 * otherwise drown the run. Silence them under vitest — unless `LOG_LEVEL` was
 * deliberately set, which always wins.
 */
function singletonLevel(): string | undefined {
  const explicit = validLevel(process.env.LOG_LEVEL);
  if (explicit) return explicit;
  if (process.env.VITEST || process.env.NODE_ENV === "test") return "silent";
  return undefined;
}

const logger = createLogger({ level: singletonLevel() });

export const debug = (msg: string | object, ...args: any[]) => logger.debug(msg, ...args);
export const info = (msg: string | object, ...args: any[]) => logger.info(msg, ...args);
export const warn = (msg: string | object, ...args: any[]) => logger.warn(msg, ...args);
export const error = (msg: string | object, ...args: any[]) => logger.error(msg, ...args);
