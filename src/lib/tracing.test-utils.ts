/**
 * Test-only OpenTelemetry plumbing (P4).
 *
 * `BasicTracerProvider` records spans, but `@opentelemetry/api`'s default
 * context manager is a no-op, so `startActiveSpan` would not make a span
 * "active" across an `await`. Production gets the real manager from
 * `@vercel/otel`; these tests install a tiny Node `AsyncLocalStorage` one so
 * nesting and the pino mixin can be asserted without starting a live SDK.
 *
 * Never imported by application code.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { context, ROOT_CONTEXT, trace } from "@opentelemetry/api";
import type { Context, ContextManager } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";

class AsyncLocalStorageContextManager implements ContextManager {
  private readonly storage = new AsyncLocalStorage<Context>();

  active(): Context {
    return this.storage.getStore() ?? ROOT_CONTEXT;
  }

  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    ctx: Context,
    fn: F,
    thisArg?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    return this.storage.run(ctx, () => fn.call(thisArg, ...args));
  }

  bind<T>(_ctx: Context, target: T): T {
    return target;
  }

  enable(): this {
    return this;
  }

  disable(): this {
    return this;
  }

  attach(_ctx: Context): { dispose(): void } {
    return { dispose() {} };
  }
}

export interface InMemoryTracing {
  exporter: InMemorySpanExporter;
  stop(): void;
}

/** Opt in, install an in-memory SDK and a real context manager. */
export function startInMemoryTracing(): InMemoryTracing {
  const previous = process.env.TRACING_ENABLED;
  process.env.TRACING_ENABLED = "1";
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  });
  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(new AsyncLocalStorageContextManager());

  return {
    exporter,
    stop() {
      exporter.reset();
      trace.disable();
      context.disable();
      if (previous === undefined) delete process.env.TRACING_ENABLED;
      else process.env.TRACING_ENABLED = previous;
    },
  };
}
