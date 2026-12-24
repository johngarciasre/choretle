/**
 * Static inventory of API routes and the calls client code makes to them.
 * Shared by the contract test and the route smoke test.
 */
import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve(__dirname, "..");

export interface Route {
  segments: string[];
  methods: Set<string>;
  file: string;
}

export interface Call {
  segments: string[];
  method: string;
  file: string;
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

export function routeTable(): Route[] {
  const apiRoot = path.join(SRC, "app", "api");
  return walk(apiRoot)
    .filter((file) => file.endsWith(`${path.sep}route.ts`))
    .map((file) => {
      const segments = path.relative(apiRoot, file).split(path.sep).slice(0, -1);
      const text = fs.readFileSync(file, "utf8");
      const methods = new Set<string>();
      for (const match of text.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) {
        methods.add(match[1]);
      }
      // withTenant() exports the wrapped handler as an alias.
      for (const match of text.matchAll(/export\s*\{\s*\w+\s+as\s+(GET|POST|PUT|PATCH|DELETE)\s*\}/g)) {
        methods.add(match[1]);
      }
      return { segments, methods, file: path.relative(SRC, file) };
    });
}

const WRAPPER_METHODS: Record<string, string> = {
  get: "GET",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  del: "DELETE",
  delete: "DELETE",
};

/** Extract the balanced argument list starting at the `(` at `openParen`. */
function callText(text: string, openParen: number): string {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let i = openParen; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(openParen, i + 1);
    }
  }
  return text.slice(openParen);
}

/** Split a call's arguments at top-level commas, respecting quotes and nesting. */
function callArgs(call: string): string[] {
  const args: string[] = [];
  let current = "";
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let i = 1; i < call.length - 1; i += 1) {
    const ch = call[i];
    if (quote) {
      current += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    if (ch === "," && depth === 0) {
      args.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

function literalApiUrls(expression: string): string[] {
  const trimmed = expression.trim();
  const direct = /^["'`](\/api\/[^"'`]*)["'`]$/.exec(trimmed);
  if (direct) return [direct[1]];
  return [];
}

/** Resolve a URL held in a local string variable (`const endpoint = ...`). */
function urlsFromExpression(expression: string, text: string): string[] {
  const direct = literalApiUrls(expression);
  if (direct.length > 0) return direct;
  const identifier = /^[A-Za-z_$][\w$]*$/.exec(expression.trim())?.[0];
  if (!identifier) return [];
  const declaration = new RegExp(
    `(?:const|let|var)\\s+${identifier}\\s*=\\s*([\\s\\S]*?);`,
  ).exec(text);
  if (!declaration) return [];
  return [...declaration[1].matchAll(/["'`](\/api\/[^"'`]*)["'`]/g)].map((match) => match[1]);
}

function explicitMethod(args: string[]): string | null {
  for (const arg of args.slice(1)) {
    const method = /^["'`](GET|POST|PUT|PATCH|DELETE)["'`]$/i.exec(arg.trim());
    if (method) return method[1].toUpperCase();
  }
  return null;
}

/** `fetch(url, { method: "POST" })` carries the verb in an options property. */
function fetchMethod(args: string[]): string | null {
  const options = args[1] ?? "";
  const method = /\bmethod\s*:\s*["'`](GET|POST|PUT|PATCH|DELETE)["'`]/i.exec(options);
  return method?.[1]?.toUpperCase() ?? null;
}

function wrapperMethod(callee: string, text: string): string | null {
  const lower = callee.toLowerCase();
  if (WRAPPER_METHODS[lower]) return WRAPPER_METHODS[lower];
  const declaration = new RegExp(
    `(?:const|let|var)\\s+${callee}\\s*=\\s*(?:async\\s*)?\\([^)]*\\bmethod\\s*=\\s*["'\`](GET|POST|PUT|PATCH|DELETE)["'\`]`,
  ).exec(text);
  return declaration?.[1]?.toUpperCase() ?? null;
}

function segmentsOf(rawUrl: string): string[] {
  return rawUrl.split("?")[0].split("/").filter(Boolean).slice(1);
}

export function clientCalls(): Call[] {
  const roots = [path.join(SRC, "app"), path.join(SRC, "components"), path.join(SRC, "hooks")];
  const files = roots
    .flatMap((root) => walk(root))
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .filter((file) => !file.includes(`${path.sep}api${path.sep}`));

  const calls: Call[] = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const rel = path.relative(SRC, file);

    // Direct `fetch(...)` calls, including a URL held in a local variable such
    // as the sign-in page's `const endpoint = ...`.
    for (const match of text.matchAll(/\bfetch\s*\(/g)) {
      const openParen = match.index! + match[0].length - 1;
      const call = callText(text, openParen);
      const args = callArgs(call);
      const method = fetchMethod(args) ?? explicitMethod(args) ?? "GET";
      for (const url of urlsFromExpression(args[0] ?? "", text)) {
        calls.push({ segments: segmentsOf(url), method, file: rel });
      }
    }

    // Calls through a local wrapper helper, e.g. `post("/api/...")` or
    // `post(`/api/.../${id}`, null, "DELETE")`. The method is the wrapper's own
    // argument when supplied, otherwise its conventional or declared default.
    for (const match of text.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const callee = match[1];
      if (callee === "fetch") continue;
      const defaultMethod = wrapperMethod(callee, text);
      if (!defaultMethod) continue;
      const openParen = match.index! + match[0].length - 1;
      const call = callText(text, openParen);
      const args = callArgs(call);
      const method = explicitMethod(args) ?? defaultMethod;
      for (const url of urlsFromExpression(args[0] ?? "", text)) {
        calls.push({ segments: segmentsOf(url), method, file: rel });
      }
    }
  }
  return calls;
}

const isPlaceholder = (segment: string) => segment.startsWith("${") || /^\[.+\]$/.test(segment);

export function resolveRoute(call: Call, routes: Route[]): Route | undefined {
  return routes.find((route) => {
    if (route.segments.length !== call.segments.length) return false;
    return route.segments.every((segment, i) => {
      const called = call.segments[i];
      if (isPlaceholder(segment) || isPlaceholder(called)) {
        return isPlaceholder(segment) && isPlaceholder(called);
      }
      return segment === called;
    });
  });
}

/** `/api/jobs/${jobId}` -> `jobs/missing-id` so a handler can be invoked. */
export function concretePath(call: Call): string {
  return `/api/${call.segments.map((s) => (isPlaceholder(s) ? "missing-id" : s)).join("/")}`;
}
