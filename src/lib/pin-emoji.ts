/**
 * The PIN keypad. 10 entries arranged like a phone keypad (3×3 plus the 10th
 * entry centered between Backspace and Clear), giving 10,000 4-pick sequences
 * protected by the 5-attempt lockout.
 *
 * Entries are stored as stable IDs, never glyphs: a platform font update must
 * not be able to break a login. Keep the set positive and kid-safe — no
 * negative expressions, hand gestures, weapons, money, or religious or
 * political symbols.
 */

export interface PinEmoji {
  id: string;
  glyph: string;
  label: string;
}

export const PIN_EMOJI: PinEmoji[] = [
  { id: "smile", glyph: "😊", label: "Smiling face" },
  { id: "star", glyph: "⭐", label: "Star" },
  { id: "heart", glyph: "💚", label: "Green heart" },
  { id: "cat", glyph: "🐱", label: "Cat" },
  { id: "dog", glyph: "🐶", label: "Dog" },
  { id: "moon", glyph: "🌙", label: "Moon" },
  { id: "pizza", glyph: "🍕", label: "Pizza" },
  { id: "bike", glyph: "🚲", label: "Bicycle" },
  { id: "rocket", glyph: "🚀", label: "Rocket" },
  { id: "rainbow", glyph: "🌈", label: "Rainbow" },
];

export const PIN_LENGTH = 4;

const BY_ID = new Map(PIN_EMOJI.map((entry) => [entry.id, entry]));

export function isPinEmojiId(id: unknown): boolean {
  return typeof id === "string" && BY_ID.has(id);
}

export function pinEmojiLabel(id: string): string {
  return BY_ID.get(id)?.label ?? id;
}

/** A PIN is a sequence of PIN_LENGTH known ids. */
export function isValidPin(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length === PIN_LENGTH &&
    value.every((entry) => isPinEmojiId(entry))
  );
}
