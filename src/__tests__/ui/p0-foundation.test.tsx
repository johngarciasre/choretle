// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const mockNav = { pathname: "/dashboard" };
vi.mock("next/navigation", () => ({
  usePathname: () => mockNav.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

import {
  Avatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Modal,
  NavBar,
  PageShell,
  Switch,
  TagPill,
} from "@/components/ui";
import { getAvatarEmoji } from "@/lib/avatar";

describe("P0 foundation primitives and responsive shell", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    mockNav.pathname = "/dashboard";
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "http://localhost/dashboard", reload: vi.fn() },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  it("Button defaults to type=button and includes disabled and focus-visible classes", () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button>Save</Button>
      </form>,
    );
    const btn = screen.getByRole("button", { name: "Save" });
    expect(btn).toHaveAttribute("type", "button");
    expect(btn.className).toContain("disabled:");
    expect(btn.className).toContain("focus-visible:");
    fireEvent.click(btn);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("Card forwards HTML attributes and supports playboard/command variants", () => {
    render(
      <>
        <Card data-testid="play" role="region" variant="playboard">
          Play
        </Card>
        <Card data-testid="cmd" variant="command">
          Cmd
        </Card>
      </>,
    );
    expect(screen.getByTestId("play")).toHaveAttribute("role", "region");
    expect(screen.getByTestId("play").className).not.toBe(screen.getByTestId("cmd").className);
  });

  it("Badge renders an inline span and TagPill defaults to type=button with aria-pressed", () => {
    render(
      <>
        <Badge status="info">Explicit</Badge>
        <TagPill active>Kitchen</TagPill>
      </>,
    );
    const badge = screen.getByText("Explicit");
    expect(badge.tagName).toBe("SPAN");
    const pill = screen.getByRole("button", { name: "Kitchen" });
    expect(pill).toHaveAttribute("type", "button");
    expect(pill).toHaveAttribute("aria-pressed", "true");
  });

  it("Modal and ConfirmDialog expose dialog semantics and close on Escape", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open onClose={onClose} title="Edit item">
        <p>Body</p>
      </Modal>,
    );
    expect(screen.getByRole("dialog", { name: "Edit item" })).toHaveAttribute("aria-modal", "true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    const onConfirm = vi.fn();
    rerender(
      <ConfirmDialog
        open
        title="Delete task"
        message="Are you sure?"
        confirmLabel="Delete"
        onConfirm={onConfirm}
        onCancel={onClose}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Delete task" })).toHaveAttribute("aria-modal", "true");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("Switch renders role=switch with aria-checked and toggles on click", () => {
    const onCheckedChange = vi.fn();
    render(<Switch checked={false} onCheckedChange={onCheckedChange} aria-label="Points enabled" />);
    const sw = screen.getByRole("switch", { name: "Points enabled" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sw);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("Avatar renders image or initials/emoji fallback and getAvatarEmoji uses only brand classes", () => {
    const { rerender } = render(<Avatar name="Mike Brady" avatarUrl="https://example.com/mike.png" />);
    expect(document.querySelector("img")).toHaveAttribute("src", "https://example.com/mike.png");

    rerender(<Avatar name="Mike Brady" userId="u-1" />);
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(/\S+/)).toBeInTheDocument();

    for (let i = 0; i < 60; i++) {
      const { bgClass } = getAvatarEmoji(`user-${i}`);
      expect(bgClass).not.toBe("bg-purple-300/20");
      expect(bgClass).not.toBe("bg-blue-300/20");
    }
  });

  it("NavBar avoids redundant /api/household fetch, exposes mobile menu & My Profile, sets aria-current, and uses smart logo href", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/auth/me") {
        return {
          ok: true,
          json: async () => ({
            authenticated: true,
            user: { id: "u1", email: "mike@brady.bunch", name: "Mike Brady", role: "parent" },
            householdId: "hh-1",
            householdName: "Brady Bunch",
            householdTheme: "teal",
            kind: "adult",
            canAuthor: true,
            canApprove: true,
            households: [{ id: "hh-1", name: "Brady Bunch", role: "parent" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<NavBar />);
    const dashboardLink = await screen.findByRole("link", { name: "Dashboard" });
    expect(dashboardLink).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: /Choretle/i })).toHaveAttribute("href", "/dashboard");
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/household?"))).toBe(false);

    // Mobile drawer toggle exists for adult sessions below lg
    const menuBtn = screen.getByRole("button", { name: "Navigation menu" });
    expect(menuBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menuBtn);
    expect(menuBtn).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(menuBtn).toHaveAttribute("aria-expanded", "false");

    // Profile dropdown keeps "MB" accessible name and links to /profile
    fireEvent.click(screen.getByRole("button", { name: "MB" }));
    expect(screen.getByRole("link", { name: /My Profile/i })).toHaveAttribute("href", "/profile");
    expect(screen.getByRole("link", { name: /Household Settings/i })).toHaveAttribute("href", "/household");
  });

  it("NavBar routes non-author logo to /jobs and hides Household Settings from non-authors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u2", email: "alice@brady.bunch", name: "Alice Nelson", role: "helper" },
              householdId: "hh-1",
              householdName: "Brady Bunch",
              householdTheme: "coral",
              kind: "adult",
              canAuthor: false,
              canApprove: true,
            }),
          };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    render(<NavBar />);
    await waitFor(() => {
      expect(screen.getByRole("link", { name: /Choretle/i })).toHaveAttribute("href", "/jobs");
    });
    fireEvent.click(screen.getByRole("button", { name: "AN" }));
    expect(screen.queryByRole("link", { name: /Household Settings/i })).not.toBeInTheDocument();
  });

  it("PageShell applies data-household-theme and data-surface-mode", async () => {
    mockNav.pathname = "/dashboard";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/auth/me") {
          return {
            ok: true,
            json: async () => ({
              authenticated: true,
              user: { id: "u1", email: "mike@brady.bunch", name: "Mike Brady", role: "parent" },
              householdId: "hh-1",
              householdName: "Brady",
              householdTheme: "teal",
              kind: "adult",
              canAuthor: true,
              canApprove: true,
            }),
          };
        }
        return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      }),
    );

    const { container, rerender } = render(
      <PageShell>
        <div>Content</div>
      </PageShell>,
    );
    await waitFor(() => {
      expect(container.querySelector("[data-household-theme='teal']")).toBeInTheDocument();
    });
    expect(container.querySelector("[data-surface-mode='command']")).toBeInTheDocument();

    mockNav.pathname = "/jobs";
    rerender(
      <PageShell mode="playboard">
        <div>Content</div>
      </PageShell>,
    );
    expect(container.querySelector("[data-surface-mode='playboard']")).toBeInTheDocument();
  });
});
