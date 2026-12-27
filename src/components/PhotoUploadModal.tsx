"use client";

import { useState } from "react";
import { error } from "@/lib/logger";
import { Button, FormField, Input, Modal, useToast } from "@/components/ui";

interface PhotoUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  objectType: string;
  objectId: string;
  onUploaded?: () => void | Promise<void>;
}

export default function PhotoUploadModal({
  isOpen,
  onClose,
  objectType,
  objectId,
  onUploaded,
}: PhotoUploadModalProps) {
  const { showToast } = useToast();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [isProbative, setIsProbative] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const urlId = `photo-url-${objectId}`;
  const titleId = `photo-title-${objectId}`;
  const proofId = `photo-proof-${objectId}`;

  async function handleUpload() {
    if (!url.trim()) return;
    setUploading(true);
    setFormError(null);

    try {
      const res = await fetch("/api/photos", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          objectType,
          objectId,
          url: url.trim(),
          title: title.trim() || undefined,
          isProbative,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to upload photo");
      }
      setUrl("");
      setTitle("");
      setIsProbative(true);
      await onUploaded?.();
      showToast("Photo added.", "success");
      onClose();
    } catch (err) {
      error({ err }, "Upload failed");
      setFormError(err instanceof Error ? err.message : "Failed to upload photo");
    } finally {
      setUploading(false);
    }
  }

  return (
    <Modal open={isOpen} onClose={onClose} title="Add Photo" className="max-w-md">
      <div className="space-y-4">
        <FormField label="Photo URL" htmlFor={urlId}>
          <Input
            id={urlId}
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/photo.jpg"
          />
        </FormField>

        <FormField label="Title (optional)" htmlFor={titleId}>
          <Input
            id={titleId}
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Give this photo a title"
          />
        </FormField>

        <label htmlFor={proofId} className="flex items-center gap-2.5 cursor-pointer min-h-10">
          <input
            id={proofId}
            type="checkbox"
            checked={isProbative}
            onChange={(e) => setIsProbative(e.target.checked)}
            className="size-4 accent-grape"
          />
          <span className="text-sm font-medium text-ink">Proof of completion</span>
        </label>

        {formError && (
          <p role="alert" className="text-sm font-bold text-coral-ink">
            {formError}
          </p>
        )}

        <div className="flex gap-2 justify-end pt-2">
          <Button variant="ghost" onClick={onClose} disabled={uploading}>
            Cancel
          </Button>
          <Button variant="accent" onClick={handleUpload} disabled={!url.trim() || uploading}>
            {uploading ? "Uploading..." : "Upload"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
