/**
 * Route-label guard (observability P3, O7).
 *
 * The label table in `docs/agents/observability-vocabulary.md` is frozen: it is
 * the same vocabulary Prometheus route labels and (P4) OpenTelemetry's
 * `next.route` use. This test reads every `route.ts` under `src/app`
 * mechanically and fails if an export is not wrapped in
 * `withRoute("<METHOD> <path>", ...)`, if the set of labels drifts from the
 * frozen table, or if a `withTenant` call escapes its `withRoute` wrapper (which
 * would leave auth untimed).
 *
 * The static derivation mirrors the doc: path is the file's directory relative
 * to `src/app` with `route` stripped, group segments `(name)` removed, dynamic
 * segments kept verbatim.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..");
const APP_ROOT = path.join(ROOT, "src", "app");
const VOCABULARY = path.join(ROOT, "docs", "agents", "observability-vocabulary.md");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

type Method = (typeof METHODS)[number];

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function routeFiles(): string[] {
  return walk(APP_ROOT)
    .filter((file) => file.endsWith(`${path.sep}route.ts`))
    .sort();
}

/** `/api/dashboard` for `src/app/api/dashboard/route.ts`. */
function labelPath(file: string): string {
  const segments = path
    .relative(APP_ROOT, file)
    .split(path.sep)
    .slice(0, -1)
    .filter((segment) => !/^\(.*\)$/.test(segment));
  return `/${segments.join("/")}`;
}

interface Export {
  method: Method;
  label: string | null;
  problem: string | null;
}

/** Every exported HTTP method and whether its binding is a `withRoute` call. */
function routeExports(file: string): Export[] {
  const text = fs.readFileSync(file, "utf8");
  const exports: Export[] = [];

  for (const match of text.matchAll(
    /export\s*\{\s*(\w+)\s+as\s+(GET|POST|PUT|PATCH|DELETE)\s*\}/g,
  )) {
    const [, local, method] = match;
    // The aliased local is the wrapper. Read its initializer (the sweep keeps
    // it a one-line `const`; anything else is a shape the guard should see).
    const declaration = new RegExp(
      `(?:const|let|var)\\s+${local}\\s*=\\s*([\\s\\S]*?);`,
    ).exec(text);
    const initializer = declaration?.[1]?.trim() ?? "";
    const wrapped = /^withRoute\(\s*"([^"]+)"/.exec(initializer);
    exports.push({
      method: method as Method,
      label: wrapped?.[1] ?? null,
      problem: wrapped
        ? null
        : `export { ${local} as ${method} } — ${local} is not bound to withRoute(...)`,
    });
  }

  // A direct `export const METHOD = withRoute(...)` is the bare-handler shape.
  for (const match of text.matchAll(
    /export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\s*=\s*([\s\S]*?);/g,
  )) {
    const [, method, initializer] = match;
    const wrapped = /^withRoute\(\s*"([^"]+)"/.exec(initializer.trim());
    exports.push({
      method: method as Method,
      label: wrapped?.[1] ?? null,
      problem: wrapped
        ? null
        : `export const ${method} = ... — not a withRoute(...) call`,
    });
  }

  // A direct exported handler function is bare by definition.
  for (const match of text.matchAll(
    /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g,
  )) {
    exports.push({
      method: match[1] as Method,
      label: null,
      problem: `export function ${match[1]} — handler export is not wrapped in withRoute(...)`,
    });
  }

  return exports;
}

function frozenLabels(): string[] {
  const doc = fs.readFileSync(VOCABULARY, "utf8");
  return [...doc.matchAll(/^\| `((?:GET|POST|PUT|PATCH|DELETE) [^`]+)` \|$/gm)].map(
    (match) => match[1],
  );
}

const files = routeFiles();
const labels = files.flatMap((file) =>
  routeExports(file).map((entry) => `${entry.method} ${labelPath(file)}`),
);
const frozen = frozenLabels();

describe("route labels (withRoute sweep)", () => {
  it("finds every route file", () => {
    expect(files.length).toBeGreaterThan(70);
  });

  it("wraps every exported HTTP method, outermost, with its frozen label", () => {
    const broken: string[] = [];

    for (const file of files) {
      const expected = labelPath(file);
      for (const entry of routeExports(file)) {
        if (entry.problem) {
          broken.push(`${path.relative(ROOT, file)}: ${entry.problem}`);
          continue;
        }
        const expectedLabel = `${entry.method} ${expected}`;
        if (entry.label !== expectedLabel) {
          broken.push(
            `${path.relative(ROOT, file)}: ${entry.method} wrapped as "${entry.label}", expected "${expectedLabel}"`,
          );
        }
      }
    }

    expect(broken).toEqual([]);
  });

  it("matches the frozen 125-entry label table", () => {
    expect(frozen).toHaveLength(125);
    expect(new Set(labels).size).toBe(labels.length);
    expect(new Set(labels)).toEqual(new Set(frozen));
  });

  it("keeps every withTenant call inside a withRoute wrapper", () => {
    const broken: string[] = [];

    for (const file of files) {
      const text = fs.readFileSync(file, "utf8");
      for (const match of text.matchAll(/withTenant\(/g)) {
        const start = text.lastIndexOf("\n", match.index) + 1;
        const end = text.indexOf("\n", match.index);
        const line = text.slice(start, end === -1 ? text.length : end);
        // Skip the import binding; only calls matter.
        if (/^\s*import\b/.test(line)) continue;
        if (!/withRoute\(\s*"[^"]+"/.test(line)) {
          broken.push(
            `${path.relative(ROOT, file)}: withTenant( call outside a withRoute( wrapper: ${line.trim()}`,
          );
        }
      }
    }

    expect(broken).toEqual([]);
  });

  it("wraps the two handler-is-the-authority routes without a tenant", () => {
    const bare = [
      path.join("api", "internal", "tick", "route.ts"),
      path.join("api", "admin", "requests", "route.ts"),
    ];

    // No route anywhere may export a bare handler function any more.
    const direct = files.flatMap((file) =>
      routeExports(file)
        .filter((entry) => entry.problem?.startsWith("export function") ?? false)
        .map((entry) => `${path.relative(ROOT, file)}: ${entry.problem}`),
    );
    expect(direct).toEqual([]);

    for (const [file, method, label] of [
      [bare[0], "POST", "POST /api/internal/tick"],
      [bare[1], "GET", "GET /api/admin/requests"],
    ] as const) {
      const full = path.join(APP_ROOT, file);
      const exports = routeExports(full);
      expect(exports).toEqual([{ method, label, problem: null }]);
      // These two carry no tenant: no withTenant binding at all.
      expect(fs.readFileSync(full, "utf8")).not.toMatch(/withTenant\(/);
    }
  });
});
