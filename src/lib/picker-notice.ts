export type PickerNotice =
  | { kind: "signed_out"; name?: string | null }
  | { kind: "timeout" };

export const PICKER_NOTICE_KEY = "choretle:picker-notice";

export function setPickerNotice(notice: PickerNotice): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(PICKER_NOTICE_KEY, JSON.stringify(notice));
  } catch {
    // Restricted storage environments should never block sign-out.
  }
}

export function consumePickerNotice(): PickerNotice | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(PICKER_NOTICE_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(PICKER_NOTICE_KEY);
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const candidate = parsed as Record<string, unknown>;
    if (candidate.kind === "timeout") {
      return { kind: "timeout" };
    }
    if (candidate.kind === "signed_out") {
      return {
        kind: "signed_out",
        name: typeof candidate.name === "string" ? candidate.name : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}
