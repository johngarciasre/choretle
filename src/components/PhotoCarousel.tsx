"use client";

import { useState } from "react";
import { Badge } from "@/components/ui";
import PhotoUploadModal from "./PhotoUploadModal";

interface Photo {
  id: string;
  url: string;
  title?: string | null;
  isProbative: boolean;
}

interface PhotoCarouselProps {
  photos: Photo[];
  objectType?: string;
  objectId: string;
  onUploaded?: () => void | Promise<void>;
}

export default function PhotoCarousel({
  photos,
  objectType = "job",
  objectId,
  onUploaded,
}: PhotoCarouselProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [showUpload, setShowUpload] = useState(false);

  const safeIndex = photos.length > 0 ? Math.min(currentIndex, photos.length - 1) : 0;
  const current = photos[safeIndex];
  const hasProbative = photos.some((p) => p.isProbative);

  return (
    <>
      {!photos || photos.length === 0 ? (
        <div className="mt-4 border-t border-ink/10 pt-4">
          <button
            type="button"
            onClick={() => setShowUpload(true)}
            className="min-h-11 px-4 py-2 rounded-full font-bold border-2 border-dashed border-ink/30 hover:border-grape/60 transition-colors text-ink-muted hover:text-grape focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
          >
            + Add Photo
          </button>
        </div>
      ) : (
        <div className="mt-4 border-t border-ink/10 pt-4 space-y-4">
          <h3 className="font-display text-lg font-bold text-ink flex items-center flex-wrap gap-2">
            <span>Photos ({photos.length})</span>
            {hasProbative && <Badge status="info">Has Proof</Badge>}
          </h3>

          <div className="relative">
            <div className="w-full h-60 sm:h-72 rounded-xl overflow-hidden bg-cream relative border border-ink/10">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={current.url}
                alt={current.title || "Photo"}
                className="w-full h-full object-cover"
              />
            </div>

            {photos.length > 1 && (
              <>
                <button
                  type="button"
                  aria-label="Previous photo"
                  onClick={() => setCurrentIndex(Math.max(0, safeIndex - 1))}
                  className="absolute left-2 top-1/2 -translate-y-1/2 size-9 rounded-full bg-white/90 hover:bg-white flex items-center justify-center shadow-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
                >
                  <span aria-hidden="true" className="text-ink text-xl font-bold leading-none">‹</span>
                </button>
                <button
                  type="button"
                  aria-label="Next photo"
                  onClick={() => setCurrentIndex(Math.min(photos.length - 1, safeIndex + 1))}
                  className="absolute right-2 top-1/2 -translate-y-1/2 size-9 rounded-full bg-white/90 hover:bg-white flex items-center justify-center shadow-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
                >
                  <span aria-hidden="true" className="text-ink text-xl font-bold leading-none">›</span>
                </button>
              </>
            )}

            <div className="flex gap-2 mt-3 overflow-x-auto pb-1">
              {photos.map((photo, index) => (
                <button
                  key={photo.id}
                  type="button"
                  aria-label={`View photo ${index + 1}`}
                  aria-current={index === safeIndex ? "true" : undefined}
                  onClick={() => setCurrentIndex(index)}
                  className={`size-14 rounded-lg overflow-hidden border-2 shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape ${
                    index === safeIndex
                      ? "border-grape"
                      : "border-transparent hover:border-grape/40"
                  }`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={photo.url} alt="" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>

            {current.title && (
              <p className="mt-2 text-sm text-ink-muted text-center">{current.title}</p>
            )}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowUpload(true)}
              className="min-h-11 px-4 py-2 rounded-full font-bold border-2 border-dashed border-ink/30 hover:border-grape/60 transition-colors text-ink-muted hover:text-grape focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape"
            >
              + Add Photo
            </button>
          </div>
        </div>
      )}

      {showUpload && (
        <PhotoUploadModal
          isOpen={showUpload}
          onClose={() => setShowUpload(false)}
          objectType={objectType}
          objectId={objectId}
          onUploaded={onUploaded}
        />
      )}
    </>
  );
}
