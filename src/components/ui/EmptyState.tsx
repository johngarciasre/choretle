import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon: React.ReactNode;
  title: string;
  message?: string;
  action?: React.ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, message, action, className }: EmptyStateProps) {
  return (
    <div className={cn("py-12 px-4 text-center", className)}>
      <div className="w-16 h-16 rounded-full bg-grape-soft text-grape-ink flex items-center justify-center mx-auto mb-4">
        {icon}
      </div>
      <h3 className="font-display text-xl font-bold text-ink">{title}</h3>
      {message && <p className="text-ink-muted mt-1 max-w-md mx-auto">{message}</p>}
      {action && <div className="mt-5 flex justify-center gap-2">{action}</div>}
    </div>
  );
}

export default EmptyState;
