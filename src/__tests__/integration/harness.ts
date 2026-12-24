/**
 * Integration test harness for Choretle.
 * 
 * Directly invokes Next.js route handlers with mock NextRequest objects,
 * providing cookie jar persistence across request chains. No server needed.
 */

import { NextRequest } from "next/server";

export interface MockResponse {
  status: number;
  body: any;
  headers: Record<string, string>;
}

interface CookieJar {
  cookies: Map<string, string>;
  
  set(name: string, value: string): void;
  get(name: string): string | null;
  clear(): void;
  getAll(): Map<string, string>;
}

export class TestHarness {
  private jar: CookieJar;
  private baseUrl: string;

  constructor(baseUrl = "http://localhost:3000") {
    this.jar = {
      cookies: new Map(),
      set(name, value) {
        this.cookies.set(name, value);
      },
      get(name) {
        return this.cookies.get(name) || null;
      },
      clear() {
        this.cookies.clear();
      },
      getAll() {
        return new Map(this.cookies);
      },
    };
    this.baseUrl = baseUrl;
  }

  /** Returns the cookie jar for inspection */
  getCookieJar(): CookieJar {
    return this.jar;
  }

  /** Clears all cookies (simulates logout) */
  clearCookies(): void {
    this.jar.clear();
  }

  /**
   * Create a mock NextRequest with the given path, method, body, and jar.
   */
  createMockRequest(
    path: string,
    method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH" = "GET",
    body?: any
  ): { request: NextRequest; handlerPath: string } {
    const url = `${this.baseUrl}${path}`;
    
    // Build cookie header from jar
    const cookiesStr: string[] = [];
    for (const [name, value] of this.jar.cookies) {
      cookiesStr.push(`${name}=${value}`);
    }

    const headers = new Headers();
    headers.set("cookie", cookiesStr.join("; "));
    
    // Also add any non-cookie headers from the jar (e.g., x-household-id, x-user-id)
    for (const [name, value] of this.jar.cookies) {
      if (name.startsWith("x-")) {
        headers.set(name, value);
      }
    }
    
    if (body && method !== "GET") {
      headers.set("content-type", "application/json");
    }

    const request = new NextRequest(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    return { request, handlerPath: path };
  }

  /**
   * Helper to extract Set-Cookie headers from response and update jar.
   */
  private async extractCookies(response: Response): Promise<void> {
    const setCookie = response.headers.get("set-cookie") || "";
    if (setCookie) {
      // Parse individual cookies (can be comma-separated for multiple)
      const cookies = setCookie.split(/,(?=\s*\w+=)/);
      for (const cookie of cookies) {
        const trimmed = cookie.trim();
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx === -1) continue;
        const name = trimmed.substring(0, eqIdx).trim().toLowerCase();
        const rest = trimmed.substring(eqIdx + 1).trim();
        
        // Check if this is a dev-session cookie
        if (name === "dev-session") {
          // Extract value before any semicolon (value can be empty for clearing)
          const semiColonIdx = rest.indexOf(";");
          const value = semiColonIdx !== -1 ? rest.substring(0, semiColonIdx).trim() : rest;
          
          if (value === "") {
            this.jar.cookies.delete("dev-session");
          } else {
            this.jar.set("dev-session", value);
          }
        }
      }
    }
  }

  /**
   * Invoke a route handler directly with mock request.
   */
  async invokeHandler(
    handlerPath: string,
    method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
    body?: any,
    params?: Record<string, string>,
    extraHeaders?: Record<string, string>
  ): Promise<MockResponse> {
    const url = new URL(`${this.baseUrl}${handlerPath}`);
    
    // Build cookie header from jar
    const cookiesStr: string[] = [];
    for (const [name, value] of this.jar.cookies) {
      cookiesStr.push(`${name}=${value}`);
    }

    const headers = new Headers();
    headers.set("cookie", cookiesStr.join("; "));
    
    // Also add any non-cookie headers from the jar (e.g., x-household-id, x-user-id)
    for (const [name, value] of this.jar.cookies) {
      if (name.startsWith("x-")) {
        headers.set(name, value);
      }
    }
    
    if (body && method !== "GET") {
      headers.set("content-type", "application/json");
    }

    // Extra headers (a scheduler token, an explicit household) for routes that
    // authenticate on something other than the cookie jar.
    for (const [name, value] of Object.entries(extraHeaders || {})) {
      headers.set(name, value);
    }

    // Create NextRequest
    const req = new NextRequest(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    // Import and invoke the handler using @ alias for vitest resolution
    let handlerModule: any;
    try {
      const relativePath = handlerPath.replace(/^\//, "").replace(/\?.*$/, "").replace(/\//g, "/");
      handlerModule = await import(`@/app/${relativePath}/route`);
    } catch {
      return { status: 404, body: { error: "Handler not found" }, headers: {} };
    }

    // Invoke the appropriate handler method
    let response: Response;
    const context = params ? [{ params: Promise.resolve(params) }] : [];
    const handler = (handlerModule as any)[method];
    if (typeof handler !== "function") {
      // Mirrors what Next.js does for a route without that method, but with a
      // distinct message so tests can tell it apart from an application 405.
      return { status: 405, body: { error: "Method not found" }, headers: {} };
    }
    if (method === "GET") {
      response = await handler(req, ...context);
    } else if (method === "POST") {
      response = await handler(req, ...context);
    } else if (method === "PUT") {
      response = await handler(req, ...context);
    } else if (method === "DELETE") {
      response = await handler(req, ...context);
    } else if (method === "PATCH") {
      response = await handler(req, ...context);
    } else {
      return { status: 405, body: { error: "Method not allowed" }, headers: {} };
    }

    const responseHeaders: Record<string, string> = {};
    for (const [key, value] of response.headers) {
      // `for...of` folds repeated headers; leave Set-Cookie for `getSetCookie`
      // below, or a route that sends several cookies (signout sends five)
      // silently reports only one.
      if (key.toLowerCase() === "set-cookie") continue;
      responseHeaders[key.toLowerCase()] = value;
    }
    // `getSetCookie()` keeps every cookie as its own line. Joined with ", "
    // so existing `toContain("dev-session=")` assertions still read naturally.
    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [];
    if (setCookies.length > 0) {
      responseHeaders["set-cookie"] = setCookies.join(", ");
    }

    let responseBody: any;
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      responseBody = await response.json();
    } else {
      responseBody = await response.text();
    }

    // Extract Set-Cookie headers and update jar
    const setCookieHeaders = response.headers.get("set-cookie");
    if (setCookieHeaders) {
      // Parse individual cookies from the header (can be semicolon or comma separated)
      const cookies = setCookieHeaders.split(/,(?=\s*\w+=)/);
      for (const cookie of cookies) {
        const trimmed = cookie.trim();
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx === -1) continue;
        const name = trimmed.substring(0, eqIdx).trim().toLowerCase();
        const rest = trimmed.substring(eqIdx + 1).trim();

        // Check if this is a dev-session cookie
        if (name === "dev-session") {
          // Extract value before any semicolon (value can be empty for clearing)
          const semiColonIdx = rest.indexOf(";");
          const value = semiColonIdx !== -1 ? rest.substring(0, semiColonIdx).trim() : rest;

          if (value === "") {
            // Cookie is being cleared
            this.jar.cookies.delete("dev-session");
          } else {
            this.jar.set("dev-session", value);
          }
        }
      }
    }

    return {
      status: response.status,
      body: responseBody,
      headers: responseHeaders,
    };
  }

  /**
   * Sign up a new user (idempotent — safe to call even if they already exist).
   * Throws when signup fails, so a broken route cannot be mistaken for success.
   */
  async signUp(email: string, name?: string, password = "test"): Promise<MockResponse> {
    const res = await this.invokeHandler("/api/auth/signup", "POST", { email, name: name || email, password });
    if (res.status !== 200) {
      throw new Error(`signUp(${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res;
  }

  /**
   * Sign in as a specific user and update the jar.
   * First attempts signup (idempotent) to ensure the user exists in dev mode.
   */
  async signIn(email: string, password = "test"): Promise<MockResponse> {
    // Ensure user exists before signing in (dev mode requires pre-existing accounts)
    await this.signUp(email, undefined, password);
    const res = await this.invokeHandler("/api/auth/signin", "POST", { email, password });
    if (res.status !== 200) {
      throw new Error(`signIn(${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res;
  }

  /**
   * Sign out (clear cookies).
   */
  async signOut(): Promise<MockResponse> {
    const response = await this.invokeHandler("/api/auth/signout", "POST");
    this.jar.clear();
    return response;
  }

  /**
   * Create a mock slate via the API.
   */
  async createSlate(name: string, householdId: string, frequency = "weekly", interval = 1): Promise<string> {
    const res = await this.invokeHandler("/api/slates", "POST", {
      name,
      householdId,
      frequency,
      interval,
    });
    if (res.status !== 200) return "";
    return res.body.id || "";
  }

  /**
   * Set the household ID cookie (simulates middleware x-household-id header).
   */
  setHouseholdId(householdId: string): void {
    this.jar.cookies.set("x-household-id", householdId);
  }

  /**
   * Clear the household ID cookie.
   */
  clearHouseholdId(): void {
    this.jar.cookies.delete("x-household-id");
  }

  /**
   * Get the current household ID from cookies, if set.
   */
  getHouseholdId(): string | null {
    return this.jar.cookies.get("x-household-id") || null;
  }
}