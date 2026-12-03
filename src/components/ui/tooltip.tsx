"use client";
import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { Slot } from "@radix-ui/react-slot";

type Anchor = { left: number; top: number; bottom: number };

export function Tooltip({ content, children, side = "top", overflowOnly = false, className, ignoreFocus }: { content: string; children: ReactElement; side?: "top" | "bottom"; overflowOnly?: boolean; className?: string; ignoreFocus?: boolean }) {
  const id = useId();
  const trigger = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const cancelTimer = useCallback(() => clearTimeout(timer.current), []);
  const dismiss = useCallback(() => { clearTimeout(timer.current); setAnchor(null); }, []);
  function show() {
    cancelTimer();
    if (!content || !trigger.current) return;
    if (overflowOnly && trigger.current.scrollWidth <= trigger.current.clientWidth && trigger.current.scrollHeight <= trigger.current.clientHeight) return;
    const rect = trigger.current.getBoundingClientRect();
    setAnchor({ left: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom });
  }
  function leave() { cancelTimer(); timer.current = setTimeout(dismiss, 100); }
  useEffect(() => cancelTimer, [cancelTimer]);
  useEffect(() => {
    if (!anchor) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dismiss(); }
    };
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchor, dismiss]);
  return <>
    <Slot ref={trigger} aria-describedby={anchor ? id : undefined}
      onPointerEnter={(event) => { if (event.pointerType === "mouse") { cancelTimer(); timer.current = setTimeout(show, 240); } }}
      onPointerLeave={leave} onPointerDown={dismiss} onFocus={ignoreFocus ? undefined : show} onBlur={dismiss}>
      {children}
    </Slot>
    {anchor && createPortal(<div id={id} role="tooltip" className={className ? `ui-tooltip ${className}` : "ui-tooltip"} onPointerEnter={cancelTimer} onPointerLeave={leave} ref={(node) => {
      if (!node) return;
      const { width, height } = node.getBoundingClientRect();
      const gap = 9;
      const above = anchor.top - height - gap;
      const below = anchor.bottom + gap;
      const useTop = side === "top" ? above >= 8 : below + height > window.innerHeight - 8;
      const left = Math.max(8, Math.min(anchor.left - width / 2, window.innerWidth - width - 8));
      node.style.left = `${left}px`;
      node.style.top = `${Math.max(8, Math.min(useTop ? above : below, window.innerHeight - height - 8))}px`;
      node.style.setProperty("--tooltip-arrow-left", `${Math.max(12, Math.min(anchor.left - left, width - 12))}px`);
      node.dataset.side = useTop ? "top" : "bottom";
    }}>{content}</div>, document.body)}
  </>;
}
