import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from "react";

type Point = { x: number; y: number };
type PreviewMedia = HTMLImageElement | HTMLVideoElement;

const originalView = { scale: 1, x: 0, y: 0 };
const maxScale = 5;

function gesture(points: Map<number, Point>) {
  const [first, second] = points.values();
  if (!second) return { ...first, distance: 1 };
  return {
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2,
    distance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
  };
}

function limitOffset(offset: number, mediaSize: number, viewportSize: number) {
  const limit = Math.max(0, (mediaSize - viewportSize) / 2);
  return Math.min(limit, Math.max(-limit, offset));
}

export function usePreviewZoom(mediaRef: RefObject<PreviewMedia | null>) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const origin = useRef<Point | null>(null);
  const suppressClick = useRef(false);
  const [view, setView] = useState(originalView);
  const [dragging, setDragging] = useState(false);

  const updateView = useCallback((viewport: HTMLDivElement, before: Point, after: Point, factor: number) => {
    const media = mediaRef.current;
    if (!media) return false;
    const width = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
    const height = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
    if (!width || !height) return false;
    const rect = viewport.getBoundingClientRect();
    const fit = Math.min(rect.width / width, rect.height / height);
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    setView((current) => {
      const scale = Math.min(maxScale, Math.max(1, current.scale * factor));
      if (scale === 1) return originalView;
      const ratio = scale / current.scale;
      // Keep the point under the fingers or cursor anchored during zoom.
      const x = after.x - centerX + (current.x - (before.x - centerX)) * ratio;
      const y = after.y - centerY + (current.y - (before.y - centerY)) * ratio;
      return {
        scale,
        x: limitOffset(x, width * fit * scale, rect.width),
        y: limitOffset(y, height * fit * scale, rect.height),
      };
    });
    return true;
  }, [mediaRef]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const zoomWithWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientHeight : 1;
      if (!event.deltaY) return;
      const cursor = { x: event.clientX, y: event.clientY };
      if (updateView(viewport, cursor, cursor, Math.exp(-event.deltaY * unit * 0.002))) event.preventDefault();
    };

    const observer = new ResizeObserver(() => setView(originalView));
    observer.observe(viewport);
    viewport.addEventListener("wheel", zoomWithWheel, { passive: false });
    return () => {
      observer.disconnect();
      viewport.removeEventListener("wheel", zoomWithWheel);
    };
  }, [updateView]);

  function start(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    const points = pointers.current;
    const point = { x: event.clientX, y: event.clientY };
    if (points.size === 0) {
      suppressClick.current = false;
      origin.current = point;
    }
    if (event.pointerType === "mouse") {
      if (view.scale === 1 || points.size) return;
      setDragging(true);
    } else if (event.pointerType !== "touch" || dragging || points.size >= 2) {
      return;
    }
    if (points.size) suppressClick.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    points.set(event.pointerId, point);
  }

  function move(event: PointerEvent<HTMLElement>) {
    const points = pointers.current;
    const viewport = viewportRef.current;
    if (!viewport || !points.has(event.pointerId)) return;

    const point = { x: event.clientX, y: event.clientY };
    const startPoint = origin.current;
    if (startPoint && Math.hypot(point.x - startPoint.x, point.y - startPoint.y) > 6) suppressClick.current = true;
    const before = gesture(points);
    points.set(event.pointerId, point);
    const after = gesture(points);
    updateView(viewport, before, after, after.distance / before.distance);
  }

  function end(event: PointerEvent<HTMLElement>) {
    if (pointers.current.delete(event.pointerId) && event.pointerType === "mouse") setDragging(false);
  }

  return {
    viewportRef,
    zoomed: view.scale > 1,
    dragging,
    transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
    pointerHandlers: { onPointerDown: start, onPointerMove: move, onPointerUp: end, onPointerCancel: end, onLostPointerCapture: end },
    isActivation: (event: MouseEvent<HTMLElement>) => event.detail === 0 || !suppressClick.current,
  };
}
