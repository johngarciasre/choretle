"use client";

/**
 * Household points switches and rates (points-economy plan §3).
 *
 * A leader edits the whole form and saves once; the route merges the payload
 * onto the stored row and enforces the parent/sub rules. Turning points off is
 * the one destructive action, so it goes through the confirmation dialog and is
 * the only save that sends `confirmPointsOff`.
 */

import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button, Card, Modal } from "@/components/ui";
import { error } from "@/lib/logger";
import type { HouseholdPointsSettings } from "@/lib/points/settings";
import { POINTS_SETTINGS_COPY as COPY } from "@/lib/points/display";
import {
  buildPointsSettingsPayload,
  subSwitchesDisabled,
  toSettingsDraft,
  type PointsSettingsDraft,
} from "@/lib/points/settingsForm";

interface Props {
  householdId: string;
  canAuthor: boolean;
}

type BooleanKey = {
  [K in keyof PointsSettingsDraft]: PointsSettingsDraft[K] extends boolean ? K : never;
}[keyof PointsSettingsDraft];

const SWITCHES: BooleanKey[] = [
  "pointsEnabled",
  "leaderboardEnabled",
  "feesEnabled",
  "penaltiesEnabled",
  "boostEnabled",
  "negativeBalanceEnabled",
  "negativeFromUndos",
  "negativeFromLost",
  "uncompletionPenaltyEnabled",
  "fullForgivenessEnabled",
  "awardsEnabled",
  "unicornEnabled",
  "couponsEnabled",
];

const FEE_RATES = ["assignmentFeePct", "verificationFeePct"] as const;

const PENALTY_RATES = [
  "lossPenaltyPct",
  "uncompletionWorkerPenaltyPct",
  "falseVerificationPenaltyPct",
  "selfAssignLossExtraPoints",
] as const;

type RateKey = (typeof FEE_RATES)[number] | (typeof PENALTY_RATES)[number];

function SwitchRow({
  id,
  label,
  help,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  help: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      htmlFor={id}
      className={`flex items-start gap-3 rounded-lg px-2 py-1.5 ${
        disabled ? "opacity-50" : "cursor-pointer hover:bg-ink/5"
      }`}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 size-5 shrink-0 accent-grape"
      />
      <span>
        <span className="block text-sm font-bold text-ink">{label}</span>
        <span className="block text-xs text-ink-muted">{help}</span>
      </span>
    </label>
  );
}

export function PointsSettingsSection({ householdId, canAuthor }: Props) {
  const [settings, setSettings] = useState<HouseholdPointsSettings | null>(null);
  const [draft, setDraft] = useState<PointsSettingsDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirmingPointsOff, setConfirmingPointsOff] = useState(false);

  useEffect(() => {
    if (!householdId || !canAuthor) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    fetch(`/api/household/${householdId}/points-settings`, { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body?.error || "Failed to load points settings");
        }
        return res.json();
      })
      .then((data: HouseholdPointsSettings) => {
        if (cancelled) return;
        setSettings(data);
        setDraft(toSettingsDraft(data));
      })
      .catch((err) => {
        if (cancelled) return;
        error({ err }, "Load points settings failed");
        setLoadError(err instanceof Error ? err.message : "Failed to load points settings");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [householdId, canAuthor]);

  if (!canAuthor) {
    return (
      <section className="space-y-4">
        <h2 className="font-display text-lg font-bold text-ink">{COPY.sectionTitle}</h2>
        <Card variant="command">
          <p className="text-sm text-ink-muted">
            Only a leader can change the household&apos;s points rules.
          </p>
        </Card>
      </section>
    );
  }

  if (loading) {
    return (
      <section className="space-y-4">
        <h2 className="font-display text-lg font-bold text-ink">{COPY.sectionTitle}</h2>
        <Card variant="command" className="text-center">
          <p className="text-sm text-ink-muted">Loading points settings...</p>
        </Card>
      </section>
    );
  }

  if (loadError || !draft || !settings) {
    return (
      <section className="space-y-4">
        <h2 className="font-display text-lg font-bold text-ink">{COPY.sectionTitle}</h2>
        <Card variant="command">
          <p role="alert" className="text-sm font-bold text-coral-ink">
            {loadError ?? "Points settings are unavailable."}
          </p>
        </Card>
      </section>
    );
  }

  const updateSwitch = (key: BooleanKey, value: boolean) => {
    setSaved(false);
    setSaveError(null);
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const updateRate = (key: RateKey, value: string) => {
    setSaved(false);
    setSaveError(null);
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const updateSeasonLength = (value: string) => {
    setSaved(false);
    setSaveError(null);
    setDraft((prev) => (prev ? { ...prev, seasonLengthWeeks: value } : prev));
  };

  const handlePointsToggle = (next: boolean) => {
    if (!next && settings.pointsEnabled) {
      // Do not move the switch or the draft: on cancel it stays where it was.
      setConfirmingPointsOff(true);
      return;
    }
    if (next && !settings.pointsEnabled) {
      // The GET value for the leaderboard is folded while points are off, so
      // keep it and let the server's stored choice survive; the helper omits it
      // from this save.
      setDraft((prev) => (prev ? { ...prev, pointsEnabled: true } : prev));
      setSaved(false);
      setSaveError(null);
      return;
    }
    updateSwitch("pointsEnabled", next);
  };

  async function save(overrides: { pointsEnabled?: boolean; confirmPointsOff?: boolean } = {}) {
    const built = buildPointsSettingsPayload(draft!, {
      pointsWereEnabled: settings?.pointsEnabled,
    });
    if (built.error || !built.payload) {
      setSaveError(built.error ?? "Invalid settings.");
      return;
    }
    if (overrides.pointsEnabled !== undefined) {
      built.payload.pointsEnabled = overrides.pointsEnabled;
    }
    if (overrides.confirmPointsOff) built.payload.confirmPointsOff = true;

    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/household/${householdId}/points-settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(built.payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `Failed to save points settings (${res.status})`);
      }
      const next = data as HouseholdPointsSettings;
      setSettings(next);
      setDraft(toSettingsDraft(next));
      setSaved(true);
      setConfirmingPointsOff(false);
    } catch (err) {
      error({ err }, "Save points settings failed");
      setSaveError(err instanceof Error ? err.message : "Failed to save points settings");
    } finally {
      setSaving(false);
    }
  }

  const subsDisabled = subSwitchesDisabled(draft.negativeBalanceEnabled);
  const showPenaltyRates = draft.penaltiesEnabled || draft.uncompletionPenaltyEnabled;
  const visibleRates: RateKey[] = [
    ...(draft.feesEnabled ? FEE_RATES : []),
    ...(showPenaltyRates ? PENALTY_RATES : []),
  ];

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <h2 className="font-display text-lg font-bold text-ink">{COPY.sectionTitle}</h2>
        <Button onClick={() => save()} disabled={saving} variant="accent" size="sm">
          {saving ? "Saving..." : "Save points settings"}
        </Button>
      </div>

      <Card variant="command" className="space-y-5">
        <p className="text-sm text-ink-muted">{COPY.sectionHelp}</p>

        {settings.pointsEnabled === false && (
          <p className="rounded-lg border border-sunny/60 bg-sunny-soft px-3 py-2 text-sm text-sunny-ink">
            {COPY.pointsOffNote}
          </p>
        )}
        {settings.pointsEnabled && settings.leaderboardEnabled === false && (
          <p className="rounded-lg border border-grape/30 bg-grape-soft px-3 py-2 text-sm text-grape-ink">
            {COPY.leaderboardOffNote}
          </p>
        )}

        {saveError && (
          <p
            role="alert"
            className="rounded-lg border border-coral/40 bg-coral-soft px-3 py-2 text-sm font-bold text-coral-ink"
          >
            {saveError}
          </p>
        )}
        {saved && !saveError && (
          <p aria-live="polite" className="text-sm font-bold text-teal-ink">
            Points settings saved.
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
          {SWITCHES.map((key) => {
            const isSub = key === "negativeFromUndos" || key === "negativeFromLost";
            // The leaderboard is hidden while points are off (§3).
            const isLeaderboard = key === "leaderboardEnabled";
            return (
              <SwitchRow
                key={key}
                id={`points-${key}`}
                label={COPY[key].label}
                help={COPY[key].help}
                checked={Boolean(draft[key])}
                disabled={isSub ? subsDisabled : isLeaderboard && !draft.pointsEnabled}
                onChange={(value) => {
                  if (key === "pointsEnabled") handlePointsToggle(value);
                  else updateSwitch(key, value);
                }}
              />
            );
          })}
        </div>

        {subsDisabled && (
          <p className="text-xs text-ink-muted">
            The two negative-balance options keep their stored choices while the parent switch is
            off; they are restored when it is turned back on.
          </p>
        )}

        {visibleRates.length > 0 && (
          <div className="border-t border-ink/10 pt-4">
            <h3 className="text-sm font-bold text-ink mb-3">Rates</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {visibleRates.map((key) => (
                <div key={key}>
                  <label htmlFor={`points-rate-${key}`} className="block text-sm font-bold text-ink mb-1">
                    {COPY[key].label}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id={`points-rate-${key}`}
                      type="number"
                      min={0}
                      max={key === "selfAssignLossExtraPoints" ? undefined : 100}
                      step={1}
                      value={draft[key]}
                      onChange={(e) => updateRate(key, e.target.value)}
                      className="w-24 rounded-lg border border-ink/15 bg-white px-3 py-2 text-sm font-bold text-ink tabular-nums focus:border-grape focus:outline-none focus-visible:ring-2 focus-visible:ring-grape/30"
                    />
                    <span className="text-sm font-bold text-ink-muted">
                      {key === "selfAssignLossExtraPoints" ? "pts" : "%"}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">{COPY[key].help}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {draft.awardsEnabled && (
          <div className="border-t border-ink/10 pt-4">
            <h3 className="text-sm font-bold text-ink mb-3">Seasons</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label
                  htmlFor="points-season-length"
                  className="block text-sm font-bold text-ink mb-1"
                >
                  {COPY.seasonLengthWeeks.label}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="points-season-length"
                    type="number"
                    min={1}
                    step={1}
                    value={draft.seasonLengthWeeks}
                    onChange={(e) => updateSeasonLength(e.target.value)}
                    className="w-24 rounded-lg border border-ink/15 bg-white px-3 py-2 text-sm font-bold text-ink tabular-nums focus:border-grape focus:outline-none focus-visible:ring-2 focus-visible:ring-grape/30"
                  />
                  <span className="text-sm font-bold text-ink-muted">weeks</span>
                </div>
                <p className="mt-1 text-xs text-ink-muted">{COPY.seasonLengthWeeks.help}</p>
              </div>
            </div>
          </div>
        )}
      </Card>

      <Modal
        open={confirmingPointsOff}
        onClose={() => {
          if (saving) return;
          setConfirmingPointsOff(false);
          setSaveError(null);
        }}
        title={COPY.pointsOffConfirmTitle}
        description={COPY.pointsOffConfirmBody}
      >
        <div className="flex items-center gap-2 text-sm font-bold text-coral-ink mb-4">
          <AlertTriangle size={18} aria-hidden="true" />
          <span>Confirm turning points off</span>
        </div>
        <div className="flex flex-col sm:flex-row justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setConfirmingPointsOff(false);
              setSaveError(null);
            }}
            disabled={saving}
          >
            {COPY.pointsOffCancel}
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={() => save({ pointsEnabled: false, confirmPointsOff: true })}
            disabled={saving}
          >
            {saving ? "Turning off..." : COPY.pointsOffConfirmAction}
          </Button>
        </div>
      </Modal>
    </section>
  );
}

export default PointsSettingsSection;
