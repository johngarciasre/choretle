// Curated list of fun, household-friendly emojis for profile avatars
const AVATAR_EMOJIS = [
  "\u{1F60A}", // smiling face
  "\u{1F60E}", // smiling face with sunglasses
  "\u{1F973}", // partying face
  "\u{1F680}", // rocket
  "\u{1F3E0}", // house
  "\u{1F31F}", // glowing star
  "\u{1F308}", // rainbow
  "\u{1F436}", // dog
  "\u{1F431}", // cat
  "\u{1F984}", // unicorn
  "\u{1F525}", // fire
  "\u{1F3C6}", // trophy
  "\u{1F3A8}", // artist palette
  "\u{26A1}", // lightning bolt
];

// Background color classes for emoji avatars
const BG_CLASSES = [
  "bg-coral-soft",
  "bg-teal-soft",
  "bg-sunny-soft",
  "bg-grape-soft",
  "bg-bubblegum-soft",
];

/**
 * Generate a deterministic random emoji avatar for a user based on their userId.
 * Returns an object with the emoji and a background color class.
 */
export function getAvatarEmoji(userId: string): { emoji: string; bgClass: string } {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    const charCode = userId.charCodeAt(i);
    hash = ((hash << 5) + charCode + (hash << 3)) & 0xffffffff;
  }

  const emojiIndex = Math.abs(hash) % AVATAR_EMOJIS.length;
  const bgIndex = Math.abs(hash >> 8) % BG_CLASSES.length;

  return {
    emoji: AVATAR_EMOJIS[emojiIndex],
    bgClass: BG_CLASSES[bgIndex],
  };
}
