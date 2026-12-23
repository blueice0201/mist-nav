import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

type Point = { x: number; y: number };
type Drag = { id: string; pointerId: number; start: Point; point: Point; moved: boolean };

const cardSelector = "[data-attachment-sort-id]";
const previewSelector = "button[data-sortable]";
const movementThreshold = 8;

export function moveAttachment<T>(items: T[], idFor: (item: T) => string, source: string, target: string): T[] {
  const from = items.findIndex((item) => idFor(item) === source);
  const to = items.findIndex((item) => idFor(item) === target);
  if (from < 0 || to < 0 || from === to) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function useAttachmentSort<E extends HTMLElement>({ enabled, items, onMove, canStart, scrollArea }: {
  enabled: boolean;
  items: { id: string; name: string }[];
  onMove: (source: string, target: string) => void;
  canStart?: () => boolean;
  scrollArea?: (list: E) => HTMLElement;
}) {
  const list = useRef<E>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [dragged, setDragged] = useState<string>();
  const [target, setTarget] = useState<string>();
  const [announcement, setAnnouncement] = useState("");

  const cardId = useCallback((element: Element | null) => {
    const card = element?.closest<HTMLElement>(cardSelector);
    return card?.parentElement === list.current ? card.dataset.attachmentSortId : undefined;
  }, []);

  const cancel = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    setDragged(undefined);
    setTarget(undefined);
  }, []);

  useEffect(() => {
    if (enabled) return cancel;
  }, [cancel, enabled]);

  useEffect(() => {
    const element = list.current;
    if (!dragged || !element) return;
    const scroller = scrollArea?.(element) ?? element;
    let frame: number;
    const scroll = () => {
      const current = drag.current;
      if (!current) return;
      const { x, y } = current.point;
      const bounds = scroller.getBoundingClientRect();
      if (x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
        const before = scroller.scrollTop;
        if (y < bounds.top + 24) scroller.scrollTop -= 6;
        else if (y > bounds.bottom - 24) scroller.scrollTop += 6;
        if (scroller.scrollTop !== before) setTarget(cardId(document.elementFromPoint(x, y)));
      }
      frame = requestAnimationFrame(scroll);
    };
    frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [cardId, dragged, scrollArea]);

  function reorder(source: string, destination: string | undefined) {
    if (!enabled || !destination || source === destination) return;
    const item = items.find(({ id }) => id === source);
    const index = items.findIndex(({ id }) => id === destination);
    if (!item || index < 0) return;
    onMove(source, destination);
    setAnnouncement(`${item.name} 已移至第 ${index + 1} 项`);
  }

  function onPointerDown(event: PointerEvent<E>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    suppressClick.current = false;
    const preview = (event.target as Element).closest<HTMLButtonElement>(previewSelector);
    const id = cardId(preview);
    if (!enabled || canStart?.() === false || !preview || preview.disabled || !id) return;
    preview.setPointerCapture(event.pointerId);
    const point = { x: event.clientX, y: event.clientY };
    drag.current = { id, pointerId: event.pointerId, start: point, point, moved: false };
  }

  function onPointerMove(event: PointerEvent<E>) {
    const current = drag.current;
    if (current?.pointerId !== event.pointerId) return;
    const { clientX: x, clientY: y } = event;
    current.point = { x, y };
    if (!current.moved) {
      if (Math.hypot(x - current.start.x, y - current.start.y) < movementThreshold) return;
      current.moved = true;
      suppressClick.current = true;
      setDragged(current.id);
      setAnnouncement("");
    }
    setTarget(cardId(document.elementFromPoint(x, y)));
  }

  function stop(event: PointerEvent<E>) {
    const current = drag.current;
    if (current?.pointerId !== event.pointerId) return;
    cancel();
    if (event.type === "pointerup" && current.moved) {
      reorder(current.id, cardId(document.elementFromPoint(event.clientX, event.clientY)));
    }
  }

  function onClickCapture(event: MouseEvent<E>) {
    if (event.detail === 0 || !suppressClick.current || !(event.target as Element).closest(previewSelector)) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  function onKeyDown(event: KeyboardEvent<E>) {
    if (event.key === "Escape" && drag.current) {
      event.preventDefault();
      suppressClick.current = true;
      cancel();
      return;
    }
    if (!enabled || drag.current || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    const id = cardId((event.target as Element).closest(previewSelector));
    if (!id) return;
    const index = items.findIndex((item) => item.id === id);
    if (index < 0) return;
    event.preventDefault();
    reorder(id, items[index + (event.key === "ArrowLeft" ? -1 : 1)]?.id);
  }

  return {
    listProps: { ref: list, onPointerDown, onPointerMove, onPointerUp: stop, onPointerCancel: stop, onLostPointerCapture: stop, onClickCapture, onKeyDown },
    sorting: (id: string) => id === dragged ? "source" as const : id === target ? "target" as const : undefined,
    announcement,
    cancel,
    isTracking: () => drag.current !== null,
  };
}
