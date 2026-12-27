import { cn } from "@/lib/utils";

type Accent = "coral" | "teal" | "sunny" | "grape" | "bubblegum" | "success" | "accent";
type CardVariant = "playboard" | "command" | "default";

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  accent?: Accent;
  variant?: CardVariant;
  children: React.ReactNode;
}

const accentBorders: Record<Accent, string> = {
  coral: "border-t-4 border-t-coral",
  teal: "border-t-4 border-t-teal",
  sunny: "border-t-4 border-t-sunny",
  grape: "border-t-4 border-t-grape",
  bubblegum: "border-t-4 border-t-bubblegum",
  success: "border-t-4 border-t-teal",
  accent: "border-t-4 border-t-accent",
};

const variantStyles: Record<CardVariant, string> = {
  default: "bg-white rounded-2xl border border-ink/10 shadow-[0_8px_30px_rgba(45,35,78,0.07)] p-6",
  playboard: "ch-play-card rounded-2xl p-5",
  command: "ch-cmd-panel rounded-xl p-5",
};

export function Card({ accent, variant = "default", className, children, ...props }: CardProps) {
  return (
    <div
      className={cn(variantStyles[variant], accent && accentBorders[accent], className)}
      {...props}
    >
      {children}
    </div>
  );
}

export default Card;
