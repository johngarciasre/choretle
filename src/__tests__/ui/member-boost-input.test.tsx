// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemberBoostInput } from "@/components/MemberBoostInput";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MemberBoostInput", () => {
  it("ignores Enter during IME composition and commits on regular Enter", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ boostPct: 15 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const onSaved = vi.fn();

    render(<MemberBoostInput userId="user-1" boostPct={10} onSaved={onSaved} />);
    const input = screen.getByLabelText("Boost:") as HTMLInputElement;

    input.focus();
    fireEvent.change(input, { target: { value: "15" } });

    // Standard IME composition (Chrome/Edge/Firefox)
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, isComposing: true });
    expect(document.activeElement).toBe(input);
    expect(fetchMock).not.toHaveBeenCalled();

    // Safari out-of-order confirming Enter (WebKit bug 165004)
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: false });
    expect(document.activeElement).toBe(input);
    expect(fetchMock).not.toHaveBeenCalled();

    // Normal Enter blurs and commits the new boost value
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, isComposing: false });
    expect(document.activeElement).not.toBe(input);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/household/members/user-1/boost",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ boostPct: 15 }),
        }),
      );
      expect(onSaved).toHaveBeenCalledWith(15);
    });
  });
});
