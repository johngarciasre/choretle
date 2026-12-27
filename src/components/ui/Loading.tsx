"use client";

import { Star } from "lucide-react";

export function PageLoader({ label }: { label?: string }) {
  return (
    <div className="min-h-[40vh] flex items-center justify-center" role="status" aria-live="polite">
      {label ? (
        <div className="text-center">
          <Star className="animate-bounce text-coral size-10 mx-auto mb-4" aria-hidden="true" />
          <p className="font-bold text-ink-muted">{label}</p>
        </div>
      ) : (
        <>
          <Star className="animate-bounce text-coral size-10" aria-hidden="true" />
          <span className="sr-only">Loading</span>
        </>
      )}
    </div>
  );
}

export default PageLoader;
