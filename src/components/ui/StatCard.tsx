import { cn } from "@/lib/utils";
import { Card } from "./Card";

type Accent = "coral" | "teal" | "sunny" | "grape" | "bubblegum" | "accent";

interface StatCardProps {
  icon: React.ReactNode;
  label: string;
  value: string | number;
  accent?: Accent;
  className?: string;
}

export function StatCard({ icon, label, value, accent = "coral", className }: StatCardProps) {
  const accentColors: Record<Accent, string> = {
    coral: "bg-coral-soft text-coral-ink",
    teal: "bg-teal-soft text-teal-ink",
    sunny: "bg-sunny-soft text-sunny-ink",
    grape: "bg-grape-soft text-grape-ink",
    bubblegum: "bg-bubblegum-soft text-bubblegum-ink",
    accent: "bg-accent-soft text-accent-ink",
  };

  return (
    <Card className={cn("p-5", className)}>
      <div className="flex items-center gap-4">
        <div
          className={cn(
            "rounded-xl w-12 h-12 shrink-0 flex items-center justify-center",
            accentColors[accent],
          )}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <div className="font-display text-2xl sm:text-3xl font-bold text-ink leading-tight">
            {value}
          </div>
          <div className="text-ink-muted text-sm mt-0.5 truncate">{label}</div>
        </div>
      </div>
    </Card>
  );
}

export default StatCard;
