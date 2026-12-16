"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Search, SearchX, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { InputSweep } from "./input-sweep";

type SelectOption = { value: string; label: string; description?: string; keywords?: string; icon?: ReactNode };
type SearchSelectProps = {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  shortcuts?: SelectOption[];
  groupLabel?: string;
  searchPlaceholder?: string;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  triggerIcon?: ReactNode;
  searchable?: boolean;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
  contentClassName?: string;
  preserveScrollOnClose?: boolean;
};

export function SearchSelect({ label, value, onValueChange, options, shortcuts = [], groupLabel, searchPlaceholder = "搜索选项…", placeholder = "暂无数据", className, disabled, triggerIcon, searchable = true, align = "start", side = "bottom", contentClassName, preserveScrollOnClose = false }: SearchSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeValue, setActiveValue] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tabbing = useRef(false);
  const interactedOutside = useRef(false);
  const id = useId();
  const normalized = query.trim().toLocaleLowerCase();
  const filtered = searchable ? options.filter((option) => [option.label, option.description, option.keywords].filter(Boolean).join(" ").toLocaleLowerCase().includes(normalized)) : options;
  const visibleOptions = [...filtered, ...shortcuts];
  const selected = [...options, ...shortcuts].find((option) => option.value === value);
  const activeIndex = visibleOptions.findIndex((option) => option.value === activeValue);
  const activeId = activeIndex < 0 ? undefined : `${id}-option-${activeIndex}`;

  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId]);

  function changeOpen(next: boolean) {
    if (next) { tabbing.current = false; interactedOutside.current = false; }
    setOpen(next);
    setQuery("");
    setActiveValue(next ? value : null);
  }
  function choose(option: SelectOption) {
    onValueChange(option.value);
    changeOpen(false);
  }
  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!visibleOptions.length) return;
      const next = activeIndex < 0 ? (event.key === "ArrowDown" ? 0 : visibleOptions.length - 1) : (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + visibleOptions.length) % visibleOptions.length;
      setActiveValue(visibleOptions[next]?.value ?? null);
    } else if (!searchable && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      setActiveValue((event.key === "Home" ? visibleOptions[0] : visibleOptions.at(-1))?.value ?? null);
    } else if (event.key === "Enter" || (!searchable && event.key === " ")) {
      event.preventDefault();
      if (activeIndex >= 0) choose(visibleOptions[activeIndex]);
    } else if (event.key === "Tab") {
      tabbing.current = true;
      triggerRef.current?.focus({ preventScroll: preserveScrollOnClose });
      changeOpen(false);
    }
  }
  function renderOption(option: SelectOption, index: number) {
    return <div key={option.value} id={`${id}-option-${index}`} role="option" aria-selected={value === option.value} className={cn("select-option", activeValue === option.value && "is-active")} onPointerMove={() => setActiveValue(option.value)} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>
      {option.icon && <span className="select-option-icon">{option.icon}</span>}
      <span className="select-option-copy"><span>{option.label}</span>{option.description && <small>{option.description}</small>}</span>
      {value === option.value && <Check size={15} className="select-check" />}
    </div>;
  }

  return <Popover.Root open={open} onOpenChange={changeOpen}>
    <Popover.Trigger asChild><button ref={triggerRef} type="button" role="combobox" aria-label={triggerIcon ? `${label}：${selected?.label || placeholder}` : label} title={triggerIcon ? `${label}：${selected?.label || placeholder}` : undefined} aria-expanded={open} aria-controls={`${id}-listbox`} aria-haspopup="listbox" disabled={disabled} onKeyDown={(event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); changeOpen(true); } }} className={cn("search-select-trigger", !selected && "is-placeholder", className)}>
      {triggerIcon || <>{selected?.icon && <span className="select-trigger-icon">{selected.icon}</span>}<span className="select-trigger-copy">{selected?.label || placeholder}</span><ChevronDown size={15} className="select-chevron" /></>}
      <InputSweep />
    </button></Popover.Trigger>
    <Popover.Portal><Popover.Content className={cn("search-select-content", contentClassName)} aria-label={`${label}选项`} align={align} side={side} sideOffset={7} collisionPadding={12} onOpenAutoFocus={(event) => {
      event.preventDefault();
      (searchable ? inputRef.current : listRef.current)?.focus({ preventScroll: true });
      // The list may not have been mounted yet when activeId first changed.
      if (activeId) requestAnimationFrame(() => document.getElementById(activeId)?.scrollIntoView({ block: "nearest" }));
    }} onInteractOutside={(event) => {
      if (event.target instanceof Node && !triggerRef.current?.contains(event.target)) interactedOutside.current = true;
    }} onCloseAutoFocus={(event) => {
      if (tabbing.current || preserveScrollOnClose) event.preventDefault();
      if (preserveScrollOnClose && !tabbing.current && !interactedOutside.current) triggerRef.current?.focus({ preventScroll: true });
    }}>
      {searchable && <div className="select-search"><Search size={16} /><input ref={inputRef} role="combobox" aria-label={`搜索${label}`} aria-expanded="true" aria-controls={`${id}-listbox`} aria-autocomplete="list" aria-activedescendant={activeId} autoComplete="off" spellCheck={false} placeholder={searchPlaceholder} value={query} onChange={(event) => { const next = event.target.value; setQuery(next); const match = options.find((option) => [option.label, option.description, option.keywords].filter(Boolean).join(" ").toLocaleLowerCase().includes(next.trim().toLocaleLowerCase())); setActiveValue(match?.value ?? null); }} onKeyDown={handleKeyDown} />{query && <button type="button" aria-label="清空筛选" onClick={() => { setQuery(""); setActiveValue(value); inputRef.current?.focus(); }}><X size={14} /></button>}<InputSweep /></div>}
      <div ref={listRef} id={`${id}-listbox`} role="listbox" aria-label={label} className="select-listbox" tabIndex={searchable ? undefined : 0} aria-activedescendant={searchable ? undefined : activeId} onKeyDown={searchable ? undefined : handleKeyDown}>
        <div role="group" aria-label={groupLabel || label} className="select-options">{groupLabel && <div className="select-group-label">{groupLabel}<span>{filtered.length}</span></div>}{filtered.length ? filtered.map(renderOption) : <div className="select-empty" role="status"><SearchX size={23} strokeWidth={1.5} /><span>暂无数据</span></div>}</div>
        {!!shortcuts.length && <div role="group" aria-label="快捷选项" className="select-shortcuts">{shortcuts.map((option, index) => renderOption(option, filtered.length + index))}</div>}
      </div>
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}
