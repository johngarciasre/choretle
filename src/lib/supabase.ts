/**
 * Supabase Client Setup for Choretle
 * 
 * This module provides typed, environment-aware Supabase client instances
 * for use across different runtime contexts (server components, server actions, middleware).
 * 
 * All clients are Edge-compatible and work in Next.js App Router.
 */

import { createServerClient, createBrowserClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";

export interface SupabaseCookie {
  name: string;
  value: string;
  options?: Parameters<NextResponse["cookies"]["set"]>[2];
}

/**
 * Copy any cookies staged by Supabase (`signInWithPassword`, `signUp`, `signOut`,
 * or token refresh) onto the outgoing NextResponse.
 */
export function applySupabaseCookies(
  response: NextResponse,
  cookies: SupabaseCookie[],
): NextResponse {
  for (const cookie of cookies) {
    response.cookies.set(cookie.name, cookie.value, cookie.options);
  }
  return response;
}

/**
 * Gets a Supabase client instance configured for use in API routes and proxy.
 * Pass `pendingCookies` whenever the call may set, refresh, or clear auth
 * cookies, then call `applySupabaseCookies(response, pendingCookies)`.
 */
export async function getSupabaseMiddlewareClient(
  request: NextRequest,
  pendingCookies?: SupabaseCookie[],
) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const cookie of cookiesToSet) {
            request.cookies.set(cookie.name, cookie.value);
            pendingCookies?.push(cookie);
          }
        },
      },
    }
  );
}

/**
 * Gets a Supabase client instance for use in client components and hooks.
 */
export function getSupabaseClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );
}

/**
 * Gets the Supabase session from a request.
 */
export async function getSession(request: NextRequest) {
  const supabase = await getSupabaseMiddlewareClient(request);
  return supabase.auth.getSession();
}
