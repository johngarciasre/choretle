// @vitest-environment happy-dom
/**
 * Render test for the sign-in / sign-up form: the first screen a person sees,
 * and the one redirect decision that differs for kids and adults.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AuthPage from "@/app/auth/signin/page";

vi.mock("next/navigation", () => ({
  usePathname: () => "/auth/signin",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("AuthPage", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/auth/me") return jsonResponse({ authenticated: false });
        if (url === "/api/auth/signin") {
          return jsonResponse({ error: "Invalid email or password" }, 401);
        }
        if (url === "/api/auth/signup") {
          return jsonResponse({ error: "Signup rejected" }, 400);
        }
        return jsonResponse({}, 404);
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("submits the sign-in form and shows the server error", async () => {
    render(<AuthPage />);

    fireEvent.change(screen.getByPlaceholderText("Email"), {
      target: { value: "parent@choretle.dev" },
    });
    fireEvent.change(screen.getByPlaceholderText("Password"), {
      target: { value: "password123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() => {
      expect(screen.getByText("Invalid email or password")).toBeTruthy();
    });

    const fetchMock = vi.mocked(fetch);
    const call = fetchMock.mock.calls.find(([url]) => String(url) === "/api/auth/signin");
    expect(call).toBeTruthy();
    const init = call![1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      email: "parent@choretle.dev",
      password: "password123",
    });
  });

  it("switches to sign-up and includes the invite code", async () => {
    render(<AuthPage />);

    fireEvent.click(screen.getByRole("button", { name: "Sign up" }));
    expect(screen.getByPlaceholderText("Name")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("Name"), { target: { value: "Sam" } });
    fireEvent.change(screen.getByPlaceholderText("Email"), {
      target: { value: "sam@choretle.dev" },
    });
    fireEvent.change(screen.getByPlaceholderText("Password"), {
      target: { value: "password123" },
    });
    fireEvent.change(screen.getByPlaceholderText("Household code (from your parent)"), {
      target: { value: "ABC123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign Up" }));

    await waitFor(() => {
      expect(screen.getByText("Signup rejected")).toBeTruthy();
    });

    const fetchMock = vi.mocked(fetch);
    const call = fetchMock.mock.calls.find(([url]) => String(url) === "/api/auth/signup");
    expect(call).toBeTruthy();
    const init = call![1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      email: "sam@choretle.dev",
      password: "password123",
      name: "Sam",
      inviteCode: "ABC123",
    });
    expect(localStorage.getItem("choretle_mode")).toBe("signup");
  });
});
