import { useRef } from "react";
import { usePreviewZoom } from "@/components/ui/use-preview-zoom";

export function ZoomablePreviewImage({ source, name, onError }: { source: string; name: string; onError: () => void }) {
  const imageRef = useRef<HTMLImageElement>(null);
  const { viewportRef, zoomed, dragging, transform, pointerHandlers } = usePreviewZoom(imageRef);

  return <div ref={viewportRef} className="attachment-preview-image" data-zoomed={zoomed || undefined}
    data-dragging={dragging || undefined} {...pointerHandlers}>
    {/* eslint-disable-next-line @next/next/no-img-element -- authenticated or local attachment */}
    <img ref={imageRef} className="attachment-preview-media" src={source} alt={name} draggable={false} onError={onError}
      style={{ transform }} />
  </div>;
}
