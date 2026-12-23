"use client";

import { useId, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export function SlidingTabs<T extends string>({ items, value, onValueChange, label, className, indicator = false }: {
  items: { value: T; label: string; content: ReactNode }[];
  value: T; onValueChange: (value: T) => void; label: string; className?: string; indicator?: boolean;
}) {
  const id = useId(); const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = Math.max(0, items.findIndex((item) => item.value === value));
  return <div className={cn("admin-tabs", className)}>
    <div className="admin-navigation" role="tablist" aria-label={label} aria-orientation="horizontal" onKeyDown={(event) => {
      const next = event.key === "ArrowRight" ? (selected + 1) % items.length
        : event.key === "ArrowLeft" ? (selected + items.length - 1) % items.length
          : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
      if (next === null) return;
      event.preventDefault(); onValueChange(items[next].value); buttons.current[next]?.focus();
    }}>
      {indicator && <span className="admin-tab-indicator" aria-hidden="true" style={{ width: `calc((100% - 10px - ${(items.length - 1) * 4}px) / ${items.length})`, transform: `translateX(calc(${selected * 100}% + ${selected * 4}px))` }} />}
      {items.map((item, index) => <button key={item.value} ref={(node) => { buttons.current[index] = node; }}
        id={`${id}-tab-${item.value}`} type="button" role="tab" aria-selected={index === selected}
        aria-controls={`${id}-panel-${item.value}`} tabIndex={index === selected ? 0 : -1}
        className={index === selected ? "active" : ""} onClick={() => onValueChange(item.value)}>{item.label}</button>)}
    </div>
    <div className="admin-slider">
      <div className="admin-slider-track" style={{ transform: `translateX(-${selected * 100}%)` }}>
        {items.map((item, index) => <div key={item.value} id={`${id}-panel-${item.value}`}
          className="admin-slider-panel" role="tabpanel" aria-labelledby={`${id}-tab-${item.value}`}
          aria-hidden={index !== selected} inert={index !== selected}>{item.content}</div>)}
      </div>
    </div>
  </div>;
}
