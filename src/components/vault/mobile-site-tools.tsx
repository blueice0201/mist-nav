"use client";

import * as Popover from "@radix-ui/react-popover";
import { ArrowDownWideNarrow, Check, ChevronLeft, ChevronRight, Grid2X2, List, Search, Settings } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

type SiteView = "grid" | "list";
type ToolPage = "tools" | "view" | "sort";
const viewOptions = [{ value: "grid", label: "网格视图", Icon: Grid2X2 }, { value: "list", label: "列表视图", Icon: List }] as const;
const pageLabels = { tools: "站点工具", view: "显示方式", sort: "排序方式" };

export function MobileSiteTools({ triggerRef, query, view, sort, sortOptions, onSearch, onViewChange, onSortChange }: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  query: string;
  view: SiteView;
  sort: string;
  sortOptions: { value: string; label: string }[];
  onSearch: () => void;
  onViewChange: (view: SiteView) => void;
  onSortChange: (sort: string) => void;
}) {
  const [page, setPage] = useState<ToolPage | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const transferringToSearch = useRef(false);
  const currentView = viewOptions.find((option) => option.value === view)?.label;
  const currentSort = sortOptions.find((option) => option.value === sort)?.label;

  useEffect(() => {
    if (!page) return;
    // Move focus to the start of the new panel when replacing the menu items.
    contentRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    function closeWhenHidden() {
      if (!triggerRef.current?.getClientRects().length) setPage(null);
    }
    window.addEventListener("resize", closeWhenHidden);
    return () => window.removeEventListener("resize", closeWhenHidden);
  }, [page, triggerRef]);

  return <Popover.Root open={page !== null} onOpenChange={(open) => setPage(open ? "tools" : null)}>
    <Popover.Trigger ref={triggerRef} className="mobile-site-tools-trigger" aria-label="站点工具：搜索、显示与排序">
      <Settings size={20} strokeWidth={1.8} aria-hidden="true" />
      {(query || sort !== "default") && <span className="mobile-site-tools-dot" aria-hidden="true" />}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content ref={contentRef} className="mobile-site-tools-menu" aria-label={pageLabels[page ?? "tools"]} align="end" sideOffset={8} collisionPadding={12}
        onCloseAutoFocus={(event) => {
          if (transferringToSearch.current) event.preventDefault();
          transferringToSearch.current = false;
        }}>
        {page === "tools" ? <div key="tools" className="mobile-site-tools-items">
          <button type="button" onClick={() => { transferringToSearch.current = true; setPage(null); onSearch(); }}>
            <Search size={17} aria-hidden="true" /><span>搜索</span>{query && <small>“{query}”</small>}<ChevronRight size={15} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setPage("view")}>
            <Grid2X2 size={17} aria-hidden="true" /><span>显示</span><small>{currentView}</small><ChevronRight size={15} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setPage("sort")}>
            <ArrowDownWideNarrow size={17} aria-hidden="true" /><span>排序</span><small>{currentSort}</small><ChevronRight size={15} aria-hidden="true" />
          </button>
        </div> : page && <div key={page} className="mobile-site-tools-items">
          <button type="button" className="mobile-site-tools-back" aria-label="返回站点工具" onClick={() => setPage("tools")}>
            <ChevronLeft size={17} aria-hidden="true" /><span>{pageLabels[page]}</span>
          </button>
          {page === "view" ? viewOptions.map(({ value, label, Icon }) => <button key={value} type="button" aria-pressed={view === value} onClick={() => { onViewChange(value); setPage(null); }}>
            <Icon size={17} aria-hidden="true" /><span>{label}</span>{view === value && <Check size={16} aria-hidden="true" />}
          </button>) : sortOptions.map(({ value, label }) => <button key={value} type="button" aria-pressed={sort === value} onClick={() => { onSortChange(value); setPage(null); }}>
            <span>{label}</span>{sort === value && <Check size={16} aria-hidden="true" />}
          </button>)}
        </div>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
