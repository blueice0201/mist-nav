"use client";

import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Search, X } from "lucide-react";
import { InputSweep } from "./input-sweep";
import { Tooltip } from "./tooltip";

export type ExpandableSearchHandle = { focus: () => void };

type ExpandableSearchProps = {
  ref?: Ref<ExpandableSearchHandle>;
  subject: string;
  placeholder: string;
  value: string;
  onValueChange: (value: string) => void;
  clearLabel?: string;
  onClear?: () => void;
  maxLength?: number;
  triggerTooltip?: boolean;
};

export function ExpandableSearch({ ref, subject, placeholder, value, onValueChange, clearLabel = "清空搜索", onClear, maxLength, triggerTooltip }: ExpandableSearchProps) {
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const query = value.trim();
  const label = `搜索${subject}`;
  const collapseLabel = `收起${subject}搜索`;

  useImperativeHandle(ref, () => ({ focus() {
    if (open) input.current?.focus({ preventScroll: true });
    else setOpen(true);
  } }), [open]);
  useLayoutEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  const triggerLabel = open ? collapseLabel : query ? `${label}（筛选中）` : label;
  const triggerButton = <button ref={trigger} type="button" className="expandable-search-trigger" aria-expanded={open} aria-controls={fieldId}
      aria-label={triggerLabel}
      title={triggerTooltip ? undefined : open ? collapseLabel : query ? `${label}：${query}` : label}
      onClick={() => { if (open) close(); else setOpen(true); }}>
      <Search size={16} aria-hidden="true" />
    </button>;

  return <div ref={box} className="expandable-search" data-open={open} data-filtered={!!query}
    onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDown={(event) => {
      if (open && event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault(); event.stopPropagation(); close();
      }
    }}>
    {triggerTooltip ? <Tooltip content={triggerLabel} side="bottom">{triggerButton}</Tooltip> : triggerButton}
    <div id={fieldId} className="expandable-search-field" inert={!open} aria-hidden={open ? undefined : true}>
      <input ref={input} aria-label={label} placeholder={placeholder} value={value} maxLength={maxLength} onChange={(event) => onValueChange(event.target.value)} />
      {value && <button type="button" className="expandable-search-clear" aria-label={clearLabel} onClick={() => {
        if (onClear) onClear(); else onValueChange("");
        input.current?.focus();
      }}><X size={14} aria-hidden="true" /></button>}
    </div>
    <InputSweep />
  </div>;
}
