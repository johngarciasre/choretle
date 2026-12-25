import { describe, expect, it } from "vitest";
import { PIN_EMOJI, PIN_LENGTH, isValidPin } from "./pin-emoji";
import { PIN_EMOJI_IDS } from "../../scripts/lib/seedShared.mjs";

describe("PIN_EMOJI", () => {
  it("contains exactly 10 entries with unique lowercase slug ids, unique glyphs, and labels", () => {
    expect(PIN_EMOJI).toHaveLength(10);

    const ids = PIN_EMOJI.map((entry) => entry.id);
    const glyphs = PIN_EMOJI.map((entry) => entry.glyph);

    expect(new Set(ids).size).toBe(10);
    expect(new Set(glyphs).size).toBe(10);

    for (const entry of PIN_EMOJI) {
      expect(entry.id).toMatch(/^[a-z0-9-]+$/);
      expect(entry.glyph.length).toBeGreaterThan(0);
      expect(entry.label.trim().length).toBeGreaterThan(0);
    }
  });

  it("matches PIN_EMOJI_IDS in scripts/lib/seedShared.mjs in order", () => {
    expect(PIN_EMOJI_IDS).toEqual(PIN_EMOJI.map((entry) => entry.id));
  });

  it("validates 4-entry sequences from the 10-entry keypad and rejects removed ids", () => {
    expect(PIN_LENGTH).toBe(4);
    expect(isValidPin(["smile", "smile", "rocket", "rainbow"])).toBe(true);
    expect(isValidPin(["unicorn", "rocket", "star", "cat"])).toBe(false);
    expect(isValidPin(["clover", "rocket", "star", "cat"])).toBe(false);
    expect(isValidPin(["smile", "star", "cat"])).toBe(false);
    expect(isValidPin(["smile", "star", "cat", "dog", "moon"])).toBe(false);
    expect(isValidPin("smile,star,cat,dog")).toBe(false);
    expect(isValidPin(null)).toBe(false);
  });
});
