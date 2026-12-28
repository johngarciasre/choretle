"use client";

import Link from "next/link";
import { cn } from "@/lib/utils";

type Variant = "primary" | "success" | "grape" | "ghost" | "danger" | "warning" | "accent";
type Size = "sm" | "md" | "lg";

interface ButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "href"> {
  variant?: Variant;
  size?: Size;
  href?: string;
  icon?: React.ReactNode;
}

function isSpreadableProp(prop: string): boolean {
  const buttonOnly = new Set([
    "type", "form", "formAction", "formEncType", "formMethod", "formNoValidate",
    "autoComplete", "autoCapitalize",
  ]);
  return !buttonOnly.has(prop);
}

function filterSpreadableProps(props: Record<string, unknown>): Record<string, unknown> {
  const filtered: Record<string, unknown> = {};
  for (const key in props) {
    if (isSpreadableProp(key)) {
      filtered[key] = props[key];
    }
  }
  return filtered;
}

export const BUTTON_BASE_STYLES =
  "rounded-full font-bold transition active:translate-y-0 inline-flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed disabled:pointer-events-none";

export function Button({
  variant = "primary",
  size = "md",
  href,
  icon,
  type = "button",
  className,
  children,
  ...props
}: ButtonProps) {
  const variantStyles: Record<Variant, string> = {
    primary: "bg-coral text-white shadow-md shadow-coral/25 hover:-translate-y-0.5 hover:brightness-105",
    accent: "bg-accent text-accent-fg shadow-md shadow-ink/15 hover:-translate-y-0.5 hover:brightness-105",
    success: "bg-teal text-white shadow-md shadow-teal/25 hover:-translate-y-0.5 hover:brightness-105",
    grape: "bg-grape text-white shadow-md shadow-grape/25 hover:-translate-y-0.5 hover:brightness-105",
    ghost: "bg-white text-ink border-2 border-ink/15 hover:border-grape/50",
    danger: "bg-coral text-white shadow-md shadow-coral/25 hover:-translate-y-0.5 hover:brightness-95",
    warning: "bg-amber-700 text-white shadow-md shadow-amber-700/25 hover:-translate-y-0.5 hover:brightness-105",
  };

  const sizeStyles: Record<Size, string> = {
    sm: "px-3.5 py-1.5 text-sm min-h-9",
    md: "px-5 py-2.5 text-sm sm:text-base min-h-10",
    lg: "px-7 py-3.5 text-base sm:text-lg min-h-12",
  };

  if (href) {
    const spreadable = filterSpreadableProps(props);
    return (
      <Link
        href={href}
        className={cn(BUTTON_BASE_STYLES, variantStyles[variant], sizeStyles[size], className)}
        {...spreadable}
      >
        {icon && <span className="shrink-0">{icon}</span>}
        {children}
      </Link>
    );
  }

  return (
    <button
      type={type}
      className={cn(BUTTON_BASE_STYLES, variantStyles[variant], sizeStyles[size], className)}
      {...props}
    >
      {icon && <span className="shrink-0">{icon}</span>}
      {children}
    </button>
  );
}

export default Button;
