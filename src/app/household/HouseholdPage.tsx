"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Star, Tag as TagIcon, Trash2, Users } from "lucide-react";
import {
  Avatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  FormField,
  Input,
  Loading,
  Modal,
  PageHeader,
  PageShell,
  Select,
  Tabs,
  useToast,
} from "@/components/ui";
import {
  normaliseHouseholdTheme,
  useAuthSession,
  type HouseholdTheme,
} from "@/components/AuthSessionProvider";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import { HouseholdAccessPanel } from "@/components/HouseholdAccessPanel";
import { PointsSettingsSection } from "@/components/PointsSettingsSection";
import { MemberBoostInput } from "@/components/MemberBoostInput";
import { BoardScopeControl } from "@/components/BoardScopeControl";
import { error } from "@/lib/logger";

type HouseholdTab = "general" | "members" | "tags" | "points" | "devices";

interface Household {
  id: string;
  name: string;
  slug: string;
  logoUrl?: string;
  timezone: string;
  weekStartDay: number;
  theme: HouseholdTheme;
  restricted_board_scope: "own" | "household";
  createdAt: string;
}

interface Tag {
  id: string;
  householdId: string;
  name: string;
  color: string;
  taskCount?: number;
  createdAt: string;
}

interface User {
  id: string;
  email: string | null;
  name: string;
  avatarUrl?: string;
  role: string;
  householdId: string;
  pointsTotal: number;
  pointsBonusPct?: number;
}

interface Invite {
  id: string;
  code: string;
  expires_at: string | null;
  used?: boolean;
}

const TAB_OPTIONS: { id: HouseholdTab; label: string }[] = [
  { id: "general", label: "General & Theme" },
  { id: "members", label: "Members & PINs" },
  { id: "tags", label: "Tags" },
  { id: "points", label: "Points & Seasons" },
  { id: "devices", label: "Tablets & Links" },
];

const THEME_OPTIONS: { id: HouseholdTheme; label: string; swatchClass: string }[] = [
  { id: "coral", label: "Coral", swatchClass: "bg-coral" },
  { id: "teal", label: "Teal", swatchClass: "bg-teal" },
  { id: "sunny", label: "Sunny", swatchClass: "bg-sunny" },
  { id: "grape", label: "Grape", swatchClass: "bg-grape" },
  { id: "bubblegum", label: "Bubblegum", swatchClass: "bg-bubblegum" },
];

const COMMON_TIMEZONES = [
  "America/Los_Angeles",
  "America/Denver",
  "America/Chicago",
  "America/New_York",
  "America/Anchorage",
  "Pacific/Honolulu",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Australia/Sydney",
  "UTC",
];

const WEEK_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const ROLE_LABELS: Record<string, string> = {
  parent: "Parent",
  helper: "Helper",
  child: "Child",
};

const ROLE_BADGE_STATUS: Record<string, "success" | "info" | "neutral"> = {
  parent: "success",
  helper: "info",
  child: "neutral",
};

function normaliseHousehold(raw: Record<string, unknown>): Household {
  const scopeRaw = raw.restrictedBoardScope ?? raw.restricted_board_scope;
  return {
    id: String(raw.id ?? ""),
    name: String(raw.name ?? ""),
    slug: String(raw.slug ?? ""),
    logoUrl:
      typeof raw.logoUrl === "string"
        ? raw.logoUrl
        : typeof raw.logo_url === "string"
          ? raw.logo_url
          : undefined,
    timezone: String(raw.timezone ?? "America/Los_Angeles"),
    weekStartDay: Number(raw.weekStartDay ?? raw.week_start_day ?? 0),
    theme: normaliseHouseholdTheme(raw.theme),
    restricted_board_scope: scopeRaw === "household" ? "household" : "own",
    createdAt: String(raw.createdAt ?? raw.created_at ?? ""),
  };
}

function formatRoleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

export default function HouseholdPage() {
  const authChecked = useAuthRedirect();
  const { session, loading: sessionLoading, refreshSession } = useAuthSession();
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState<HouseholdTab>("general");
  const [localHouseholdId, setLocalHouseholdId] = useState<string | null>(null);

  const activeHouseholdId = localHouseholdId ?? session?.householdId ?? null;
  const currentUserId = session?.user?.id ?? null;
  const canAuthor = Boolean(session?.canAuthor || (localHouseholdId && !session?.householdId));
  const showPoints = Boolean(session?.pointsEnabled);

  // Data loading states
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [household, setHousehold] = useState<Household | null>(null);
  const [users, setUsers] = useState<User[]>([]);

  // Create / join household state
  const [newHouseholdName, setNewHouseholdName] = useState("");
  const [showJoin, setShowJoin] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [onboardingError, setOnboardingError] = useState<string | null>(null);

  // General settings state
  const [editingName, setEditingName] = useState(false);
  const [tempName, setTempName] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);

  // Invite codes (join codes) management state
  const [invites, setInvites] = useState<Invite[]>([]);
  const [loadingInvites, setLoadingInvites] = useState(false);
  const [showGenerateCode, setShowGenerateCode] = useState(false);
  const [generatingPermanent, setGeneratingPermanent] = useState(false);
  const [pendingRevokeInvite, setPendingRevokeInvite] = useState<Invite | null>(null);
  const [revokingInvite, setRevokingInvite] = useState(false);

  // Tag management state
  const [tags, setTags] = useState<Tag[]>([]);
  const [loadingTags, setLoadingTags] = useState(false);
  const [showTagForm, setShowTagForm] = useState(false);
  const [editingTag, setEditingTag] = useState<Tag | null>(null);
  const [tagName, setTagName] = useState("");
  const [tagColor, setTagColor] = useState("#6D35C7");
  const [tagError, setTagError] = useState<string | null>(null);
  const [savingTag, setSavingTag] = useState(false);
  const [pendingDeleteTag, setPendingDeleteTag] = useState<Tag | null>(null);
  const [deletingTag, setDeletingTag] = useState(false);

  // Member management state
  const [pendingRoleChange, setPendingRoleChange] = useState<{
    user: User;
    newRole: string;
  } | null>(null);
  const [changingRole, setChangingRole] = useState(false);
  const [pendingRemoveMember, setPendingRemoveMember] = useState<User | null>(null);
  const [removingMember, setRemovingMember] = useState(false);

  const loadHouseholdData = useCallback(async (fid: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [householdRes, usersRes] = await Promise.all([
        fetch(`/api/household?${new URLSearchParams({ id: fid })}`, { credentials: "include" }),
        fetch(`/api/users?householdId=${encodeURIComponent(fid)}`, { credentials: "include" }),
      ]);

      const householdData = await householdRes.json().catch(() => ({}));
      const usersData = await usersRes.json().catch(() => ({}));

      if (!householdRes.ok || !usersRes.ok) {
        throw new Error(
          householdData?.error ||
            usersData?.error ||
            `Failed to load household data (${householdRes.status}/${usersRes.status})`,
        );
      }

      const rawHousehold = (householdData.household ?? householdData) as Record<string, unknown>;
      setHousehold(normaliseHousehold(rawHousehold));
      setUsers(usersData.users ?? []);
    } catch (err) {
      error({ err }, "Failed to load household data");
      setLoadError(err instanceof Error ? err.message : "Failed to load household data.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadTags = useCallback(async (fid: string) => {
    setLoadingTags(true);
    try {
      const response = await fetch("/api/tags", {
        headers: { "x-household-id": fid },
        credentials: "include",
      });
      if (response.ok) {
        const data = await response.json();
        setTags(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      error({ err }, "Failed to load tags");
    } finally {
      setLoadingTags(false);
    }
  }, []);

  const loadInvites = useCallback(async (fid: string) => {
    setLoadingInvites(true);
    try {
      const response = await fetch(`/api/household/join?householdId=${encodeURIComponent(fid)}`, {
        credentials: "include",
      });
      if (response.ok) {
        const data = await response.json();
        setInvites(data.invites || []);
      }
    } catch (err) {
      error({ err }, "Failed to load invites");
    } finally {
      setLoadingInvites(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") document.title = "Choretle - Household";
  }, []);

  useEffect(() => {
    if (!authChecked || !activeHouseholdId) return;
    void loadHouseholdData(activeHouseholdId);
    void loadTags(activeHouseholdId);
    if (canAuthor) {
      void loadInvites(activeHouseholdId);
    } else {
      setInvites([]);
    }
  }, [authChecked, activeHouseholdId, canAuthor, loadHouseholdData, loadTags, loadInvites]);

  const handleCreateHousehold = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHouseholdName.trim()) return;
    setOnboardingError(null);

    try {
      const response = await fetch("/api/household", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newHouseholdName.trim(), weekStartDay: 0 }),
        credentials: "include",
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `Server error ${response.status}`);
      }

      const createdId = String(data.household.id);
      setLocalHouseholdId(createdId);
      await refreshSession();
      showToast("Household created!", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create household.";
      error({ err }, `Failed to create household: ${msg}`);
      setOnboardingError(msg);
      showToast(msg, "error");
    }
  };

  const handleJoinHousehold = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCode.trim()) return;
    setOnboardingError(null);

    try {
      const response = await fetch("/api/household/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: joinCode.trim() }),
        credentials: "include",
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Failed to join household.");

      const joinedId = String(data.household.id);
      setLocalHouseholdId(joinedId);
      await refreshSession();
      showToast("Joined household!", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to join household. Please try again.";
      error({ err }, "Failed to join household");
      setOnboardingError(msg);
      showToast(msg, "error");
    }
  };

  const updateHouseholdSetting = async (
    patch: { name?: string; timezone?: string; weekStartDay?: number; theme?: HouseholdTheme },
    successMessage: string,
  ): Promise<boolean> => {
    if (!activeHouseholdId) return false;
    setSavingSettings(true);
    try {
      const response = await fetch(`/api/household/${encodeURIComponent(activeHouseholdId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
        credentials: "include",
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || "Failed to update household settings.");
      }

      setHousehold((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          name: typeof data.name === "string" ? data.name : prev.name,
          timezone: typeof data.timezone === "string" ? data.timezone : prev.timezone,
          weekStartDay:
            data.weekStartDay !== undefined
              ? Number(data.weekStartDay)
              : patch.weekStartDay ?? prev.weekStartDay,
          theme: normaliseHouseholdTheme(data.theme ?? patch.theme ?? prev.theme),
        };
      });

      if (patch.theme) {
        const nextTheme = normaliseHouseholdTheme(data.theme ?? patch.theme);
        document.documentElement.setAttribute("data-household-theme", nextTheme);
        await refreshSession();
      } else if (patch.timezone || patch.name) {
        await refreshSession();
      }

      showToast(successMessage, "success");
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update household settings.";
      error({ err }, msg);
      showToast(msg, "error");
      return false;
    } finally {
      setSavingSettings(false);
    }
  };

  const handleUpdateHouseholdName = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!tempName.trim()) return;
    const ok = await updateHouseholdSetting({ name: tempName.trim() }, "Household name saved.");
    if (ok) setEditingName(false);
  };

  const handleSubmitTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tagName.trim() || !activeHouseholdId) return;
    setSavingTag(true);
    setTagError(null);
    try {
      const isEditing = Boolean(editingTag);
      const response = await fetch("/api/tags", {
        method: isEditing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          isEditing
            ? { id: editingTag!.id, name: tagName.trim(), color: tagColor }
            : { name: tagName.trim(), color: tagColor },
        ),
        credentials: "include",
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Failed to save tag.");

      if (isEditing) {
        setTags((prev) => prev.map((t) => (t.id === data.id ? data : t)));
        showToast("Tag updated.", "success");
      } else {
        setTags((prev) => [...prev, data]);
        showToast("Tag created.", "success");
      }
      setShowTagForm(false);
      setEditingTag(null);
      setTagName("");
      setTagColor("#6D35C7");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save tag.";
      error({ err }, msg);
      setTagError(msg);
    } finally {
      setSavingTag(false);
    }
  };

  const handleConfirmDeleteTag = async () => {
    if (!pendingDeleteTag) return;
    setDeletingTag(true);
    try {
      const response = await fetch("/api/tags", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: pendingDeleteTag.id }),
        credentials: "include",
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Failed to delete tag.");

      setTags((prev) => prev.filter((t) => t.id !== pendingDeleteTag.id));
      setPendingDeleteTag(null);
      showToast("Tag deleted.", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to delete tag.";
      error({ err }, msg);
      showToast(msg, "error");
    } finally {
      setDeletingTag(false);
    }
  };

  const handleConfirmRoleChange = async () => {
    if (!pendingRoleChange) return;
    setChangingRole(true);
    const { user, newRole } = pendingRoleChange;
    try {
      const response = await fetch("/api/users", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, role: newRole }),
        credentials: "include",
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Failed to update member role.");

      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, role: newRole } : u)));
      setPendingRoleChange(null);
      if (user.id === currentUserId) {
        await refreshSession();
      }
      showToast(`${user.name} is now a ${formatRoleLabel(newRole)}.`, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update member role.";
      error({ err }, msg);
      showToast(msg, "error");
    } finally {
      setChangingRole(false);
    }
  };

  const handleConfirmDeleteMember = async () => {
    if (!pendingRemoveMember) return;
    setRemovingMember(true);
    const target = pendingRemoveMember;
    try {
      const response = await fetch("/api/users", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: target.id }),
        credentials: "include",
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Failed to remove member.");

      setUsers((prev) => prev.filter((u) => u.id !== target.id));
      setPendingRemoveMember(null);
      showToast(`${target.name} removed from the household.`, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to remove member.";
      error({ err }, msg);
      showToast(msg, "error");
    } finally {
      setRemovingMember(false);
    }
  };

  const handleGenerateInvite = async () => {
    if (!activeHouseholdId) return;
    try {
      const response = await fetch("/api/household/join/generate-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ permanent: generatingPermanent }),
        credentials: "include",
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Failed to generate invite code.");

      setInvites((prev) => [data.invite, ...prev]);
      setShowGenerateCode(false);
      setGeneratingPermanent(false);
      showToast("Join code generated.", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to generate invite code.";
      error({ err }, msg);
      showToast(msg, "error");
    }
  };

  const handleConfirmInvalidateInvite = async () => {
    if (!pendingRevokeInvite) return;
    setRevokingInvite(true);
    const { id, code } = pendingRevokeInvite;
    try {
      const response = await fetch(`/api/household/join/${encodeURIComponent(code)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Failed to revoke invite code.");

      setInvites((prev) => prev.filter((i) => i.id !== id));
      setPendingRevokeInvite(null);
      showToast("Join code revoked.", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to revoke invite code.";
      error({ err }, msg);
      showToast(msg, "error");
    } finally {
      setRevokingInvite(false);
    }
  };

  const formatExpiry = (expiresAt: string | null): string => {
    if (!expiresAt) return "Permanent";
    const date = new Date(expiresAt);
    if (date < new Date()) return "Expired";
    const now = new Date();
    const diffMs = date.getTime() - now.getTime();
    const days = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
    if (days <= 0) return "Expires today";
    if (days === 1) return "Expires tomorrow";
    if (days < 30) return `Expires in ${days} days`;
    const months = Math.floor(days / 30);
    return `Expires in ${months} month${months > 1 ? "s" : ""}`;
  };

  if (!authChecked || sessionLoading || (activeHouseholdId && loading && !household)) {
    return (
      <PageShell mode="command">
        <Loading label="Loading household..." />
      </PageShell>
    );
  }

  if (!activeHouseholdId) {
    return (
      <PageShell mode="command">
        <PageHeader
          title="Welcome to Choretle!"
          subtitle="Create a household or join an existing one to get started."
        />

        <div className="max-w-lg space-y-6">
          {onboardingError && (
            <p
              role="alert"
              className="rounded-lg border border-coral/40 bg-coral-soft px-4 py-3 text-sm font-bold text-coral-ink"
            >
              {onboardingError}
            </p>
          )}

          <Card variant="command" accent="accent" className="space-y-4">
            <form onSubmit={handleCreateHousehold} className="space-y-4">
              <FormField label="Household Name" htmlFor="new-household-name">
                <Input
                  id="new-household-name"
                  type="text"
                  placeholder="Enter household name"
                  value={newHouseholdName}
                  onChange={(e) => setNewHouseholdName(e.target.value)}
                  required
                />
              </FormField>
              <Button
                type="submit"
                variant="accent"
                size="lg"
                className="w-full"
                disabled={!newHouseholdName.trim()}
              >
                Create Household
              </Button>
            </form>

            <div className="pt-4 border-t border-ink/10 text-center">
              <p className="text-sm text-ink-muted mb-2">or</p>
              <button
                type="button"
                onClick={() => setShowJoin((prev) => !prev)}
                className="text-sm font-bold text-grape-ink hover:underline"
              >
                Join an existing household
              </button>
            </div>
          </Card>

          {showJoin && (
            <Card variant="command" accent="grape">
              <form onSubmit={handleJoinHousehold} className="space-y-4">
                <FormField label="Join Code" htmlFor="join-household-code">
                  <Input
                    id="join-household-code"
                    type="text"
                    placeholder="Enter household join code"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value)}
                    required
                  />
                </FormField>
                <Button
                  type="submit"
                  variant="grape"
                  size="lg"
                  className="w-full"
                  disabled={!joinCode.trim()}
                >
                  Join Household
                </Button>
              </form>
            </Card>
          )}
        </div>
      </PageShell>
    );
  }

  if (loadError && !household) {
    return (
      <PageShell mode="command">
        <PageHeader title="Household Settings" />
        <Card variant="command" className="text-center py-8 space-y-4">
          <EmptyState
            icon={<Star size={32} className="text-grape" />}
            title="Could not load household"
            message={loadError}
            action={
              <Button
                variant="accent"
                onClick={() => void loadHouseholdData(activeHouseholdId)}
              >
                Try again
              </Button>
            }
          />
        </Card>
      </PageShell>
    );
  }

  const timezoneOptions =
    household?.timezone && !COMMON_TIMEZONES.includes(household.timezone)
      ? [household.timezone, ...COMMON_TIMEZONES]
      : COMMON_TIMEZONES;

  const isSelfDemotion =
    pendingRoleChange !== null &&
    pendingRoleChange.user.id === currentUserId &&
    pendingRoleChange.user.role === "parent" &&
    pendingRoleChange.newRole !== "parent";

  return (
    <PageShell mode="command">
      <PageHeader
        title={household?.name ?? "Household Settings"}
        subtitle="Manage your household theme, members, tags, points economy, and devices."
        actions={
          <Button variant="ghost" size="sm" href="/dashboard">
            Back to Dashboard
          </Button>
        }
      />

      <div className="space-y-6">
        <Tabs
          options={TAB_OPTIONS}
          value={activeTab}
          onChange={setActiveTab}
          ariaLabel="Household settings sections"
        />

        {activeTab === "general" && (
          <section className="space-y-4" role="tabpanel" aria-label="General & Theme">
            <Card variant="command" className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor="household-name-input"
                      className="block text-sm font-bold text-ink"
                    >
                      Household Name
                    </label>
                    {canAuthor && !editingName && (
                      <button
                        type="button"
                        onClick={() => {
                          setTempName(household?.name || "");
                          setEditingName(true);
                        }}
                        aria-label="Edit household name"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-bold text-ink-muted hover:bg-ink/5 hover:text-ink"
                      >
                        <Pencil size={12} aria-hidden="true" />
                        Edit
                      </button>
                    )}
                  </div>
                  {editingName && canAuthor ? (
                    <form onSubmit={handleUpdateHouseholdName} className="flex gap-2">
                      <Input
                        id="household-name-input"
                        type="text"
                        value={tempName}
                        onChange={(e) => setTempName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") setEditingName(false);
                        }}
                        autoFocus
                      />
                      <Button
                        type="submit"
                        size="sm"
                        variant="accent"
                        disabled={savingSettings || !tempName.trim()}
                      >
                        Save
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setEditingName(false)}
                        disabled={savingSettings}
                      >
                        Cancel
                      </Button>
                    </form>
                  ) : (
                    <p className="text-sm font-semibold text-ink py-2">{household?.name}</p>
                  )}
                </div>

                <div>
                  <FormField label="Timezone" htmlFor="household-timezone">
                    <Select
                      id="household-timezone"
                      value={household?.timezone ?? "America/Los_Angeles"}
                      disabled={!canAuthor || savingSettings}
                      onChange={(e) =>
                        void updateHouseholdSetting(
                          { timezone: e.target.value },
                          "Timezone updated.",
                        )
                      }
                    >
                      {timezoneOptions.map((tz) => (
                        <option key={tz} value={tz}>
                          {tz}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                </div>

                <div>
                  <FormField label="Week Starts On" htmlFor="household-week-start">
                    <Select
                      id="household-week-start"
                      value={String(household?.weekStartDay ?? 0)}
                      disabled={!canAuthor || savingSettings}
                      onChange={(e) =>
                        void updateHouseholdSetting(
                          { weekStartDay: Number(e.target.value) },
                          "Week start day updated.",
                        )
                      }
                    >
                      {WEEK_DAYS.map((day, idx) => (
                        <option key={day} value={String(idx)}>
                          {day}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                </div>
              </div>

              <div className="pt-5 border-t border-ink/10 space-y-2">
                <div>
                  <h2 className="text-sm font-bold text-ink">Household Theme</h2>
                  <p className="text-xs text-ink-muted">
                    Choose the accent color shared across your household&apos;s Playboard and Command
                    views.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2.5 pt-1" role="group" aria-label="Theme color">
                  {THEME_OPTIONS.map((option) => {
                    const selected = (household?.theme ?? "coral") === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-label={option.label}
                        aria-pressed={selected}
                        disabled={!canAuthor || savingSettings}
                        onClick={() =>
                          void updateHouseholdSetting(
                            { theme: option.id },
                            `Theme updated to ${option.label}.`,
                          )
                        }
                        className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape disabled:opacity-50 ${
                          selected
                            ? "border-ink bg-ink text-cream shadow-sm"
                            : "border-ink/15 bg-white text-ink hover:border-ink/40"
                        }`}
                      >
                        <span
                          className={`size-4 rounded-full border border-black/15 ${option.swatchClass}`}
                          aria-hidden="true"
                        />
                        <span>{option.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {canAuthor && (
                <div className="pt-5 border-t border-ink/10">
                  <BoardScopeControl
                    householdId={activeHouseholdId}
                    canAuthor={canAuthor}
                    value={household?.restricted_board_scope === "household" ? "household" : "own"}
                    onSaved={(scope) =>
                      setHousehold((prev) =>
                        prev ? { ...prev, restricted_board_scope: scope } : prev,
                      )
                    }
                  />
                </div>
              )}

              {!canAuthor && (
                <p className="pt-4 border-t border-ink/10 text-sm text-ink-muted">
                  Only a leader can change household settings.
                </p>
              )}
            </Card>
          </section>
        )}

        {activeTab === "members" && (
          <div className="space-y-8" role="tabpanel" aria-label="Members & PINs">
            <section className="space-y-4">
              <h2 className="font-display text-lg font-bold text-ink flex items-center gap-2">
                <Users size={20} aria-hidden="true" />
                Household Members
              </h2>

              {users.length === 0 ? (
                <Card variant="command">
                  <EmptyState
                    icon={<Users size={32} />}
                    title="No Household Members Yet"
                    message="Add household members to get started with chore assignments!"
                  />
                </Card>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {users.map((user) => (
                    <Card key={user.id} variant="command" className="space-y-4">
                      <div className="flex items-center gap-3">
                        <Avatar
                          name={user.name}
                          userId={user.id}
                          avatarUrl={user.avatarUrl}
                          size="md"
                          preferEmoji
                        />
                        <div className="flex-1 min-w-0">
                          <h3 className="font-display text-base font-bold text-ink truncate">
                            {user.name}
                          </h3>
                          {user.email ? (
                            <p className="text-xs text-ink-muted truncate">{user.email}</p>
                          ) : (
                            <p className="text-xs text-ink-muted">No email (PIN profile)</p>
                          )}
                        </div>
                      </div>

                      <div className="space-y-3 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-muted">Role:</span>
                          <Badge status={ROLE_BADGE_STATUS[user.role] ?? "info"}>
                            {formatRoleLabel(user.role)}
                          </Badge>
                        </div>

                        {canAuthor && (
                          <FormField label={`Role for ${user.name}`} htmlFor={`role-${user.id}`}>
                            <Select
                              id={`role-${user.id}`}
                              aria-label={`Role for ${user.name}`}
                              value={user.role}
                              onChange={(e) => {
                                const nextRole = e.target.value;
                                if (nextRole === user.role) return;
                                setPendingRoleChange({ user, newRole: nextRole });
                              }}
                            >
                              <option value="parent">Parent</option>
                              <option value="helper">Helper</option>
                              <option value="child">Child</option>
                            </Select>
                          </FormField>
                        )}

                        {showPoints && (
                          <div className="flex items-center justify-between">
                            <span className="text-ink-muted">Total Points:</span>
                            <Badge status="points">
                              <span className="tabular-nums">
                                {user.pointsTotal.toLocaleString()} pts
                              </span>
                            </Badge>
                          </div>
                        )}

                        {canAuthor && (
                          <MemberBoostInput
                            userId={user.id}
                            boostPct={user.pointsBonusPct ?? 0}
                            onSaved={(boostPct) =>
                              setUsers((prev) =>
                                prev.map((u) =>
                                  u.id === user.id ? { ...u, pointsBonusPct: boostPct } : u,
                                ),
                              )
                            }
                          />
                        )}
                      </div>

                      {canAuthor && users.length > 1 && (
                        <div className="pt-3 border-t border-ink/10">
                          <button
                            type="button"
                            onClick={() => setPendingRemoveMember(user)}
                            className="w-full rounded-lg px-3 py-2 text-xs font-bold text-coral-ink hover:bg-coral-soft transition"
                          >
                            Remove member
                          </button>
                        </div>
                      )}
                    </Card>
                  ))}
                </div>
              )}
            </section>

            {/* Join Codes */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-lg font-bold text-ink">Join Codes</h2>
                {canAuthor && (
                  <Button
                    variant="accent"
                    size="sm"
                    onClick={() => setShowGenerateCode((prev) => !prev)}
                  >
                    {showGenerateCode ? "Cancel" : "+ Generate Code"}
                  </Button>
                )}
              </div>

              {!canAuthor && (
                <Card variant="command">
                  <p className="text-sm text-ink-muted">
                    Only a leader can generate or revoke household join codes.
                  </p>
                </Card>
              )}

              {canAuthor && showGenerateCode && (
                <Card variant="command" className="space-y-3">
                  <p className="text-sm font-bold text-ink">Generate a new join code</p>
                  <label className="flex items-center gap-2 text-sm font-medium text-ink-muted cursor-pointer">
                    <input
                      type="checkbox"
                      checked={generatingPermanent}
                      onChange={(e) => setGeneratingPermanent(e.target.checked)}
                      className="size-4 accent-grape"
                    />
                    Make this code permanent (no expiry)
                  </label>
                  <Button onClick={handleGenerateInvite} variant="accent" size="sm">
                    Generate Code
                  </Button>
                </Card>
              )}

              {loadingInvites ? (
                <Card variant="command" className="text-center">
                  <p className="text-sm text-ink-muted">Loading join codes...</p>
                </Card>
              ) : invites.length === 0 ? (
                <Card variant="command">
                  <EmptyState
                    icon={<Plus size={28} />}
                    title="No Join Codes Yet"
                    message="Generate a join code to share with household members."
                  />
                </Card>
              ) : (
                <div className="space-y-2">
                  {invites.map((invite) => {
                    const isExpired = invite.expires_at && new Date(invite.expires_at) < new Date();
                    const isPermanent = !invite.expires_at;
                    return (
                      <Card
                        key={invite.id}
                        variant="command"
                        className="flex flex-wrap items-center justify-between gap-3 py-3"
                      >
                        <div className="space-y-1">
                          <code className="text-base font-bold text-grape-ink">{invite.code}</code>
                          <div className="flex items-center gap-2 text-xs">
                            <span
                              className={`font-bold ${
                                isExpired
                                  ? "text-coral-ink"
                                  : isPermanent
                                    ? "text-sunny-ink"
                                    : "text-ink-muted"
                              }`}
                            >
                              {formatExpiry(invite.expires_at)}
                            </span>
                            {invite.used && (
                              <Badge status="success">Used</Badge>
                            )}
                          </div>
                        </div>
                        {canAuthor && (
                          <button
                            type="button"
                            onClick={() => setPendingRevokeInvite(invite)}
                            className="rounded-lg px-3 py-1.5 text-sm font-bold text-coral-ink hover:bg-coral-soft transition"
                            title="Revoke this code"
                          >
                            Revoke
                          </button>
                        )}
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {activeTab === "tags" && (
          <section className="space-y-4" role="tabpanel" aria-label="Tags">
            <div className="flex flex-wrap justify-between items-center gap-3">
              <h2 className="font-display text-lg font-bold text-ink flex items-center gap-2">
                <TagIcon size={20} aria-hidden="true" />
                Tags
              </h2>
              {canAuthor && (
                <Button
                  onClick={() => {
                    setEditingTag(null);
                    setTagName("");
                    setTagColor("#6D35C7");
                    setTagError(null);
                    setShowTagForm(true);
                  }}
                  variant="accent"
                  size="sm"
                  icon={<Plus size={16} />}
                >
                  Add Tag
                </Button>
              )}
            </div>

            {loadingTags ? (
              <Card variant="command" className="text-center">
                <p className="text-sm text-ink-muted">Loading tags...</p>
              </Card>
            ) : tags.length === 0 ? (
              <Card variant="command">
                <EmptyState
                  icon={<TagIcon size={32} />}
                  title="No Tags Yet"
                  message="Create tags to organize your tasks and slates!"
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {tags.map((tag) => (
                  <Card key={tag.id} variant="command" className="space-y-3">
                    <div className="flex justify-between items-center gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="size-4 shrink-0 rounded-full border border-ink/15"
                          style={{ backgroundColor: tag.color || "#6D35C7" }}
                          aria-hidden="true"
                        />
                        <h3 className="font-display text-base font-bold text-ink truncate">
                          {tag.name}
                        </h3>
                      </div>
                      <span className="text-xs font-medium text-ink-muted tabular-nums shrink-0">
                        {tag.taskCount ?? 0} tasks
                      </span>
                    </div>

                    {canAuthor && (
                      <div className="flex gap-2 pt-2 border-t border-ink/10">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTag(tag);
                            setTagName(tag.name);
                            setTagColor(tag.color || "#6D35C7");
                            setTagError(null);
                            setShowTagForm(true);
                          }}
                          className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-bold text-ink-muted hover:bg-ink/5 hover:text-ink"
                        >
                          <Pencil size={12} aria-hidden="true" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDeleteTag(tag)}
                          className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-bold text-coral-ink hover:bg-coral-soft"
                        >
                          <Trash2 size={12} aria-hidden="true" />
                          Delete
                        </button>
                      </div>
                    )}
                  </Card>
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === "points" && (
          <div role="tabpanel" aria-label="Points & Seasons">
            <PointsSettingsSection householdId={activeHouseholdId} canAuthor={canAuthor} />
          </div>
        )}

        {activeTab === "devices" && (
          <div role="tabpanel" aria-label="Tablets & Links">
            <HouseholdAccessPanel
              householdId={activeHouseholdId}
              members={users}
              canAuthor={canAuthor}
              onChanged={() => loadHouseholdData(activeHouseholdId)}
            />
          </div>
        )}
      </div>

      {/* Add / Edit Tag Modal */}
      <Modal
        open={showTagForm}
        onClose={() => {
          if (savingTag) return;
          setShowTagForm(false);
          setEditingTag(null);
          setTagError(null);
        }}
        title={editingTag ? "Edit Tag" : "Create Tag"}
      >
        <form onSubmit={handleSubmitTag} className="space-y-4">
          {tagError && (
            <p
              role="alert"
              className="rounded-lg border border-coral/40 bg-coral-soft px-3 py-2 text-sm font-bold text-coral-ink"
            >
              {tagError}
            </p>
          )}
          <FormField label="Tag Name" htmlFor="tag-name-input">
            <Input
              id="tag-name-input"
              type="text"
              value={tagName}
              onChange={(e) => setTagName(e.target.value)}
              placeholder="Enter tag name"
              required
              autoFocus
            />
          </FormField>
          <FormField label="Color" htmlFor="tag-color-hex">
            <div className="flex items-center gap-3">
              <input
                type="color"
                aria-label="Pick tag color"
                value={tagColor}
                onChange={(e) => setTagColor(e.target.value)}
                className="size-10 rounded-lg border border-ink/15 cursor-pointer bg-white p-0.5"
              />
              <Input
                id="tag-color-hex"
                type="text"
                value={tagColor}
                onChange={(e) => setTagColor(e.target.value)}
                placeholder="#6D35C7"
                className="font-mono"
              />
            </div>
          </FormField>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setShowTagForm(false);
                setEditingTag(null);
                setTagError(null);
              }}
              disabled={savingTag}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="accent"
              size="sm"
              disabled={savingTag || !tagName.trim()}
            >
              {savingTag ? "Saving..." : editingTag ? "Update Tag" : "Create Tag"}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete Tag ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(pendingDeleteTag)}
        title="Delete tag"
        message={`Delete "${pendingDeleteTag?.name ?? ""}"? This cannot be undone.`}
        confirmLabel="Delete Tag"
        destructive
        busy={deletingTag}
        onConfirm={() => void handleConfirmDeleteTag()}
        onCancel={() => setPendingDeleteTag(null)}
      />

      {/* Change Member Role ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(pendingRoleChange)}
        title="Change member role"
        message={
          pendingRoleChange
            ? `Change ${pendingRoleChange.user.name}'s role from ${formatRoleLabel(pendingRoleChange.user.role)} to ${formatRoleLabel(pendingRoleChange.newRole)}?${
                isSelfDemotion
                  ? " Warning: you are changing your own role and will lose leader authoring access."
                  : ""
              }`
            : ""
        }
        confirmLabel="Change role"
        destructive={isSelfDemotion}
        busy={changingRole}
        onConfirm={() => void handleConfirmRoleChange()}
        onCancel={() => setPendingRoleChange(null)}
      />

      {/* Remove Member ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(pendingRemoveMember)}
        title="Remove member"
        message={`Remove "${pendingRemoveMember?.name ?? ""}" from this household?`}
        confirmLabel="Remove member"
        destructive
        busy={removingMember}
        onConfirm={() => void handleConfirmDeleteMember()}
        onCancel={() => setPendingRemoveMember(null)}
      />

      {/* Revoke Invite ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(pendingRevokeInvite)}
        title="Revoke join code"
        message={`Revoke the code "${pendingRevokeInvite?.code ?? ""}"?`}
        confirmLabel="Revoke"
        destructive
        busy={revokingInvite}
        onConfirm={() => void handleConfirmInvalidateInvite()}
        onCancel={() => setPendingRevokeInvite(null)}
      />
    </PageShell>
  );
}
