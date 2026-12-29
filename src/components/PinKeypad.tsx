"use client";

import { Delete, RotateCcw } from "lucide-react";
import { PIN_EMOJI } from "@/lib/pin-emoji";
import { cn } from "@/lib/utils";

interface PinKeypadProps {
  value: string[];
  onSelect: (id: string) => void;
  onBackspace: () => void;
  onClear: () => void;
  disabled?: boolean;
  blurred?: boolean;
  compact?: boolean;
}

export function PinKeypad({
  value,
  onSelect,
  onBackspace,
  onClear,
  disabled = false,
  blurred = false,
  compact = false,
}: PinKeypadProps) {
  const firstNine = PIN_EMOJI.slice(0, 9);
  const lastEntry = PIN_EMOJI[9];
  const canEdit = !disabled && value.length > 0;

  const keyClass = cn(
    "flex aspect-square items-center justify-center rounded-2xl border-2 border-ink/12 border-b-4 border-b-ink/20 bg-white shadow-xs transition hover:border-accent active:translate-y-0.5 active:border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape disabled:opacity-50",
    compact ? "text-2xl" : "text-4xl leading-none sm:text-5xl",
  );

  const actionClass = cn(
    "flex aspect-square flex-col items-center justify-center rounded-2xl border-2 border-ink/12 bg-cream text-ink-muted shadow-xs transition hover:bg-white hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape disabled:opacity-40",
    compact ? "p-1" : "p-2",
  );

  return (
    <div
      data-testid="pin-keypad"
      data-blurred={blurred ? "true" : "false"}
      className={cn(
        "mx-auto grid grid-cols-3 transition duration-200",
        compact ? "max-w-[260px] gap-2" : "max-w-xs gap-3",
        blurred && "blur-sm opacity-60 pointer-events-none select-none",
      )}
    >
      {firstNine.map((entry) => (
        <button
          key={entry.id}
          type="button"
          onClick={() => onSelect(entry.id)}
          disabled={disabled}
          aria-label={entry.label}
          className={keyClass}
        >
          {entry.glyph}
        </button>
      ))}

      <button
        type="button"
        onClick={onBackspace}
        disabled={!canEdit}
        aria-label="Backspace"
        className={actionClass}
      >
        <Delete className="size-5" aria-hidden="true" />
        <span className="mt-0.5 text-xs font-bold">Backspace</span>
      </button>

      {lastEntry ? (
        <button
          key={lastEntry.id}
          type="button"
          onClick={() => onSelect(lastEntry.id)}
          disabled={disabled}
          aria-label={lastEntry.label}
          className={keyClass}
        >
          {lastEntry.glyph}
        </button>
      ) : null}

      <button
        type="button"
        onClick={onClear}
        disabled={!canEdit}
        aria-label="Clear"
        className={actionClass}
      >
        <RotateCcw className="size-5" aria-hidden="true" />
        <span className="mt-0.5 text-xs font-bold">Clear</span>
      </button>
    </div>
  );
}
