"use client";

import { cn } from "@/lib/utils";
import { getAvatarEmoji } from "@/lib/avatar";

type AvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

interface AvatarProps {
  name: string;
  userId?: string | null;
  avatarUrl?: string | null;
  size?: AvatarSize;
  preferEmoji?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: "size-6 text-xs",
  sm: "size-8 text-sm",
  md: "size-10 text-base",
  lg: "size-14 text-2xl",
  xl: "size-20 text-3xl",
};

export function Avatar({
  name,
  userId,
  avatarUrl,
  size = "md",
  preferEmoji = false,
  className,
}: AvatarProps) {
  const sizeClass = SIZE_CLASSES[size];

  if (avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={avatarUrl}
        alt={name}
        className={cn("rounded-full object-cover shrink-0 bg-cream", sizeClass, className)}
      />
    );
  }

  if (preferEmoji && userId) {
    const { emoji, bgClass } = getAvatarEmoji(userId);
    return (
      <span
        aria-label={name}
        className={cn(
          "inline-flex items-center justify-center rounded-full shrink-0",
          bgClass,
          sizeClass,
          className,
        )}
      >
        <span aria-hidden="true">{emoji}</span>
      </span>
    );
  }

  const initials = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .toUpperCase()
    .slice(0, 2) || "?";

  return (
    <span
      className={cn(
        "inline-flex items-center justify-center rounded-full shrink-0 bg-accent-soft text-accent-ink font-display font-bold",
        sizeClass,
        className,
      )}
    >
      {initials}
    </span>
  );
}

export default Avatar;
