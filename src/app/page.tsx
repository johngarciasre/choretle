"use client";

import { Tablet, RefreshCw, Award } from "lucide-react";
import { Badge, Button, Card, PageShell } from "@/components/ui";
import { statusStyle } from "@/lib/statusColor";

export default function LandingPage() {
  return (
    <PageShell mode="frontdoor">
      <div className="space-y-10 py-6 sm:py-10">
        {/* Asymmetric Editorial Hero */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-7 space-y-5">
            <h1 className="font-display text-4xl sm:text-6xl font-bold text-ink leading-[1.08] tracking-tight">
              Household chores that run themselves fairly.
            </h1>
            <p className="text-base sm:text-lg text-ink-muted leading-relaxed max-w-xl">
              Kids tap picture PINs on a shared tablet with no email required, rotations stay fair
              automatically, and optional seasons turn finished work into printable certificates.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button variant="accent" size="lg" href="/auth/signin">
                Get Started
              </Button>
              <Button
                variant="ghost"
                size="lg"
                href="/profiles"
                icon={<Tablet className="size-5" aria-hidden="true" />}
              >
                Shared Tablet Picker
              </Button>
            </div>
          </div>

          {/* Preview Card */}
          <div className="lg:col-span-5">
            <Card variant="playboard" className="p-5 sm:p-6 space-y-3">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-ink/10">
                <span className="text-xs font-bold uppercase tracking-wide text-ink-muted">
                  Kitchen Tablet Preview
                </span>
                <Badge status="points">85 pts</Badge>
              </div>
              <div className="rounded-xl border border-ink/10 bg-cream/60 px-4 py-3 flex items-center justify-between gap-3">
                <span className="text-sm font-bold text-ink">Empty Dishwasher</span>
                <Badge status="todo">{statusStyle("todo").label}</Badge>
              </div>
              <div className="rounded-xl border border-ink/10 bg-cream/60 px-4 py-3 flex items-center justify-between gap-3">
                <span className="text-sm font-bold text-ink">Fold Laundry</span>
                <Badge status="under_review">{statusStyle("under_review").label}</Badge>
              </div>
              <div className="rounded-xl border border-ink/10 bg-cream/60 px-4 py-3 flex items-center justify-between gap-3">
                <span className="text-sm font-bold text-ink">Feed the Dog</span>
                <Badge status="done">{statusStyle("done").label}</Badge>
              </div>
            </Card>
          </div>
        </section>

        {/* Real Shipped Differentiators */}
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-4" aria-label="Core features">
          <Card variant="command" className="space-y-2">
            <div className="w-10 h-10 rounded-xl bg-accent-soft text-accent-ink flex items-center justify-center">
              <Tablet className="size-5" aria-hidden="true" />
            </div>
            <h2 className="font-display text-xl font-bold text-ink">Picture PINs for Kids</h2>
            <p className="text-sm text-ink-muted leading-relaxed">
              Enroll one family tablet once and let kids sign in by tapping a four-picture code — no child email accounts needed.
            </p>
          </Card>
          <Card variant="command" className="space-y-2">
            <div className="w-10 h-10 rounded-xl bg-teal-soft text-teal-ink flex items-center justify-center">
              <RefreshCw className="size-5" aria-hidden="true" />
            </div>
            <h2 className="font-display text-xl font-bold text-ink">Fair Rotations &amp; Reviews</h2>
            <p className="text-sm text-ink-muted leading-relaxed">
              Occurrence-anchored turns, takeover requests, and a calm leader review queue keep every chore crystal clear.
            </p>
          </Card>
          <Card variant="command" className="space-y-2">
            <div className="w-10 h-10 rounded-xl bg-sunny-soft text-sunny-ink flex items-center justify-center">
              <Award className="size-5" aria-hidden="true" />
            </div>
            <h2 className="font-display text-xl font-bold text-ink">Seasons &amp; Certificates</h2>
            <p className="text-sm text-ink-muted leading-relaxed">
              Turn on optional points and seasons for replayable podium ceremonies, printable certificates, and household coupons.
            </p>
          </Card>
        </section>
      </div>
    </PageShell>
  );
}
