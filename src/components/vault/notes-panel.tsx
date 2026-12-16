"use client";

import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as Popover from "@radix-ui/react-popover";
import { Archive, ArchiveRestore, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Check, Ellipsis, KeyRound, Link, Loader2, LockKeyhole, LockKeyholeOpen, Pencil, Pin, Search, Settings, SortDesc, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ExpandableSearch, type ExpandableSearchHandle } from "@/components/ui/expandable-search";
import { InputSweep } from "@/components/ui/input-sweep";
import { Dialog, DialogContent, DialogHeader, DialogTrigger } from "@/components/ui/dialog";
import { SearchSelect } from "@/components/ui/search-select";
import { Tooltip } from "@/components/ui/tooltip";
import { NOTES_PAGE_SIZE, noteAttachmentUrl, noteBodyPresent, noteDayKey, noteTimeLabel, noteTitle, type Note, type NotesPage, type NoteSaveResult } from "@/lib/notes";
import { notesRequest, reorderNotes as reorderNotesRequest } from "@/lib/notes-client";
import { ApiError } from "@/lib/utils";
import { toast } from "sonner";
import { NoteAttachmentList } from "./note-attachments";
import { emptyNoteDraft, NoteComposer, type NoteDraft } from "./note-composer";
import { NoteShareDialog } from "./note-share-dialog";
import { useNoteComposerDock } from "./use-note-composer-dock";
import { NoteMarkdown } from "./note-content";
import { NotePasswordDialog } from "./note-password-dialog";
import { NotePreviewIndex, type ViewMode } from "./note-preview-index";
import { NoteCardDock } from "./note-card-dock";

type NoteAccessAction = "unlock" | "relock" | "protect" | "change";
type NoteSort = "updated" | "created" | "title" | "weigh";

const explain = (error: unknown) => error instanceof Error ? error.message : "操作未完成，请重试";
const dayLabel = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "short" });
const monthLabel = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long" });
const calendarYearMin = 1970;
const calendarYearMax = 9999;
const calendarMonthOptions = Array.from({ length: 12 }, (_, index) => ({ value: String(index), label: `${index + 1}月` }));
const emptyPage: NotesPage = { items: [], nextCursor: null };

type Day = { key: string; start: number; end: number; label: string };
function NoteCalendar({ query, selected, onSelect, version, archived, mobile = false }: { query: string; selected: Day | null; onSelect: (day: Day | null) => void; version: number; archived: boolean; mobile?: boolean }) {
  const panelId = useId();
  const [month, setMonth] = useState(() => {
    const date = mobile && selected ? new Date(selected.start) : new Date();
    return new Date(date.getFullYear(), date.getMonth(), 1);
  });
  const [open, setOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draftMonth, setDraftMonth] = useState(() => String(month.getMonth()));
  const [result, setResult] = useState<{ key: string; active: boolean[] }>();
  const year = month.getFullYear(); const number = month.getMonth();
  const count = new Date(year, number + 1, 0).getDate();
  const edges = Array.from({ length: count + 1 }, (_, index) => Math.max(0, new Date(year, number, index + 1).getTime()));
  const filters = new URLSearchParams({ edges: edges.join(","), q: query });
  if (archived) filters.set("archived", "1");
  const params = filters.toString();
  const key = `${version}:${params}`;
  useEffect(() => {
    const controller = new AbortController();
    void notesRequest<{ active: boolean[] }>(`/calendar?${params}`, { signal: controller.signal })
      .then(({ active }) => { if (!controller.signal.aborted) setResult({ key, active }); }).catch(() => {});
    return () => controller.abort();
  }, [params, key]);
  const today = noteDayKey(new Date());
  const active = result?.key === key ? result.active : [];
  function changePickerOpen(next: boolean) {
    if (next) setDraftMonth(String(number));
    setPickerOpen(next);
  }
  function jumpToMonth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setMonth(new Date(Number(values.get("year")), Number(draftMonth), 1));
    setPickerOpen(false);
  }
  return <div className="notes-calendar">
    {!mobile && <Button className="notes-calendar-toggle" variant="ghost" size="sm" aria-expanded={open} aria-controls={panelId} onClick={() => { if (open) setPickerOpen(false); setOpen(!open); }}><CalendarDays size={16} />{selected?.label || "按日期查看"}</Button>}
    <div id={panelId} className={`notes-calendar-content${open ? " is-open" : ""}`}>
      <div className="notes-calendar-heading">
        <Popover.Root open={pickerOpen} onOpenChange={changePickerOpen}>
          <Popover.Trigger className="notes-calendar-period" aria-label={`选择年月：${monthLabel.format(month)}`}>
            <span aria-live="polite">{monthLabel.format(month)}</span><ChevronDown size={14} aria-hidden="true" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className="notes-calendar-picker" aria-label="选择年月" align="start" sideOffset={6} collisionPadding={12}>
              <form onSubmit={jumpToMonth}>
                <label>年份<input type="number" name="year" min={calendarYearMin} max={calendarYearMax} defaultValue={year} required /></label>
                <div className="notes-calendar-month-field">
                  <span aria-hidden="true">月份</span>
                  <SearchSelect label="月份" value={draftMonth} onValueChange={setDraftMonth} options={calendarMonthOptions} searchable={false} className="notes-calendar-month-trigger" contentClassName="notes-calendar-month-options" />
                </div>
                <Button type="submit" size="sm">跳转</Button>
              </form>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <div>
          <button type="button" aria-label="上个月" disabled={year === calendarYearMin && number === 0} onClick={() => setMonth(new Date(year, number - 1, 1))}><ChevronLeft size={16} /></button>
          <button type="button" aria-label="下个月" disabled={year === calendarYearMax && number === 11} onClick={() => setMonth(new Date(year, number + 1, 1))}><ChevronRight size={16} /></button>
        </div>
      </div>
      <div className="notes-calendar-grid">
        {["一", "二", "三", "四", "五", "六", "日"].map((day) => <span key={day}>周{day}</span>)}
        {Array.from({ length: (month.getDay() + 6) % 7 }, (_, index) => <span key={`blank-${index}`} aria-hidden="true" />)}
        {edges.slice(0, -1).map((start, index) => {
          const date = new Date(start); const key = noteDayKey(date); const label = dayLabel.format(date);
          return <button type="button" key={key} data-active={active[index] ? "true" : undefined} aria-current={key === today ? "date" : undefined} aria-pressed={key === selected?.key}
            aria-label={`${label}${active[index] ? "，有笔记" : ""}`} onClick={() => onSelect(key === selected?.key ? null : { key, start, end: edges[index + 1], label })}>{index + 1}</button>;
        })}
      </div>
    </div>
  </div>;
}

type NoteToolPage = "settings" | "search" | "calendar" | "sort";
const toolLabels = { settings: "笔记设置", search: "搜索笔记", calendar: "按日期查看", sort: "排序笔记" };
const sortLabels: Record<NoteSort, string> = { weigh: "默认排序", title: "A-Z 排序", updated: "更新时间", created: "创建时间" };
const sortOptions: NoteSort[] = ["weigh", "title", "updated", "created"];

function MobileNotesTools({ triggerRef, searchRef, query, onQueryChange, onSearch, archived, onArchive, busy, selected, onSelect, calendarQuery, calendarVersion, sort, onSortChange }: {
  triggerRef: RefObject<HTMLButtonElement | null>; searchRef: Ref<ExpandableSearchHandle>;
  query: string; onQueryChange: (query: string) => void; onSearch: (query: string) => void;
  archived: boolean; onArchive: () => void; busy: boolean;
  selected: Day | null; onSelect: (day: Day | null) => void; calendarQuery: string; calendarVersion: number;
  sort: NoteSort; onSortChange: (sort: NoteSort) => void;
}) {
  const [page, setPage] = useState<NoteToolPage | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(searchRef, () => ({ focus: () => {
    if (input.current) input.current.focus({ preventScroll: true });
    else setPage("search");
  } }), []);
  useLayoutEffect(() => {
    if (page) (input.current ?? content.current?.querySelector("button"))?.focus({ preventScroll: true });
  }, [page]);
  useEffect(() => {
    if (!page) return;
    const mobile = window.matchMedia("(max-width: 760px)");
    const closeOnDesktop = () => { if (!mobile.matches) setPage(null); };
    mobile.addEventListener("change", closeOnDesktop);
    return () => mobile.removeEventListener("change", closeOnDesktop);
  }, [page]);

  return <Popover.Root open={page !== null} onOpenChange={(open) => setPage(open ? "settings" : null)}>
    <Popover.Trigger ref={triggerRef} className="mobile-notes-tools-trigger" aria-label="笔记设置">
      <Settings size={20} strokeWidth={1.8} aria-hidden="true" />
      {(query.trim() || selected || archived || sort !== "updated") && <span className="mobile-site-tools-dot" aria-hidden="true" />}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content ref={content} className="mobile-site-tools-menu mobile-notes-tools-menu" data-page={page} aria-label={page ? toolLabels[page] : undefined} align="end" sideOffset={8}
        collisionPadding={page === "settings" ? 12 : { top: 12, bottom: 12, left: 0, right: 0 }}
        onOpenAutoFocus={(event) => {
          if (input.current) { event.preventDefault(); input.current.focus({ preventScroll: true }); }
        }}>
        {page === "settings" ? <div className="mobile-site-tools-items">
          <button type="button" onClick={() => setPage("search")}>
            <Search size={17} aria-hidden="true" /><span>搜索</span>{query.trim() && <small>{query.trim()}</small>}<ChevronRight size={15} aria-hidden="true" />
          </button>
          <button type="button" disabled={busy} onClick={() => { onArchive(); setPage(null); }}>
            {archived ? <ArchiveRestore size={17} aria-hidden="true" /> : <Archive size={17} aria-hidden="true" />}<span>{archived ? "返回随手记" : "归档"}</span><ChevronRight size={15} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setPage("sort")}>
            <SortDesc size={17} aria-hidden="true" /><span>排序</span>{sort !== "updated" && <small>{sortLabels[sort]}</small>}<ChevronRight size={15} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setPage("calendar")}>
            <CalendarDays size={17} aria-hidden="true" /><span>按日期查看</span>{selected && <small>{selected.label}</small>}<ChevronRight size={15} aria-hidden="true" />
          </button>
        </div> : page && <>
          <div className="mobile-notes-tools-heading">
            <button type="button" aria-label="返回笔记设置" onClick={() => setPage("settings")}><ChevronLeft size={18} aria-hidden="true" /></button>
            <span>{toolLabels[page]}</span>
          </div>
          {page === "search" ? <form className="mobile-notes-search" role="search" onSubmit={(event) => {
            event.preventDefault(); onSearch(query); setPage(null);
          }}>
            <div className="search-box">
              <Search size={19} strokeWidth={1.7} aria-hidden="true" />
              <input ref={input} type="text" inputMode="search" enterKeyHint="search" aria-label="搜索笔记正" placeholder="搜索笔记…" value={query} maxLength={200} onChange={(event) => onQueryChange(event.target.value)} />
              <button type="button" className="mobile-notes-search-clear" aria-label="清空笔记搜索" disabled={!query} onClick={() => { onQueryChange(""); onSearch(""); input.current?.focus(); }}><X size={16} aria-hidden="true" /></button>
              <InputSweep />
            </div>
            <button type="submit" className="mobile-notes-search-close">收起</button>
          </form> : page === "sort" ? <div className="mobile-site-tools-items mobile-notes-sort-items">
            {sortOptions.map((option) => <button key={option} type="button" aria-pressed={sort === option} onClick={() => { onSortChange(option); setPage(null); }}>
              <span>{sortLabels[option]}</span>{sort === option && <Check size={16} aria-hidden="true" />}
            </button>)}
          </div> : <NoteCalendar mobile query={calendarQuery} selected={selected} onSelect={(day) => { onSelect(day); setPage(null); }} version={calendarVersion} archived={archived} />}
        </>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function NotesPanel({ version, onChange, searchRef, active, scrollRef, mobileToolsSlot, mobileToolsKey, wide, onToggleWide }: {
  version: number; onChange: () => void; searchRef: Ref<ExpandableSearchHandle>; active: boolean; scrollRef: RefObject<HTMLDivElement | null>; mobileToolsSlot: HTMLDivElement | null; mobileToolsKey: string; wide: boolean; onToggleWide: () => void;
}) {
  const [draft, setDraft] = useState(emptyNoteDraft);
  const [composeDialog, setComposeDialog] = useState({ open: false, x: 0, y: 0 });
  const [edit, setEdit] = useState<{ note: Note; draft: NoteDraft }>();
  const [editSession, setEditSession] = useState(0);
  const [saving, setSaving] = useState<number | "new">(); const [opening, setOpening] = useState<number>();
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState(""); const [search, setSearch] = useState(""); const [selected, setSelected] = useState<Day | null>(null);
  const [sort, setSort] = useState<NoteSort>("updated"); const [sortOpen, setSortOpen] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("lines");
  const [ignoreTooltipFocus, setIgnoreTooltipFocus] = useState(false);
  const [page, setPage] = useState(emptyPage); const [pageKey, setPageKey] = useState(""); const [pageFilter, setPageFilter] = useState<string>(); const [loadError, setLoadError] = useState("");
  const [pagination, setPagination] = useState<{ page: NotesPage; error?: string }>();
  const [reader, setReader] = useState<Note>(); const [readerOpen, setReaderOpen] = useState(false); const [deleteTarget, setDeleteTarget] = useState<number>(); const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(""); const [listError, setListError] = useState(""); const [retry, setRetry] = useState(0);
  const [unpinNote, setUnpinNote] = useState<Note>();
  const [accessTarget, setAccessTarget] = useState<{ mode: NoteAccessAction; note: Note; trigger: HTMLButtonElement | null }>();
  const [menu, setMenu] = useState<{ id: number; boundary: HTMLDivElement | null }>();
  const [shareDialogNoteId, setShareDialogNoteId] = useState<number | null>(null);
  const [archived, setArchived] = useState(false); const [organizing, setOrganizing] = useState(false);
  const activeMenu = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLElement>(null);
  const archiveToggle = useRef<HTMLButtonElement>(null);
  const mobileToolsTrigger = useRef<HTMLButtonElement>(null);
  const mobileSearch = useRef<ExpandableSearchHandle>(null);
  const desktopSearch = useRef<ExpandableSearchHandle>(null);
  useImperativeHandle(searchRef, () => ({ focus() {
    if (mobileToolsTrigger.current?.getClientRects().length) mobileSearch.current?.focus();
    else desktopSearch.current?.focus();
  } }), []);
  const composerSlot = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const docked = useNoteComposerDock(active && !archived, scrollRef, composerSlot, launcher);
  const listRequest = useRef<{ controller: AbortController; filter: string } | null>(null);
  const [calendarRevision, setCalendarRevision] = useState(0);
  const [noteScanId, setNoteScanId] = useState<number | null>(null);
  const noteScanToken = useRef(0);
  const noteScanClear = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => noteScanClear.current?.(), []);
  const moreRequest = useRef<AbortController | null>(null);
  const moreMarker = useRef<HTMLDivElement>(null);
  const params = new URLSearchParams();
  if (archived) params.set("archived", "1");
  if (search) params.set("q", search);
  if (selected) { params.set("from", String(selected.start)); params.set("to", String(selected.end)); }
  if (sort !== "updated") params.set("sort", sort);
  const filter = params.toString(); const key = `${version}:${retry}:${filter}`;
  const cursor = key === pageKey ? page.nextCursor : null;
  const moreStatus = cursor && pagination?.page === page ? pagination : undefined;
  const more = !!moreStatus && moreStatus.error === undefined;
  const moreError = moreStatus?.error;
  useLayoutEffect(() => () => {
    moreRequest.current?.abort();
    moreRequest.current = null;
  }, [key, cursor]);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    listRequest.current = { controller, filter };
    void notesRequest<NotesPage>(filter ? `?${filter}` : "", { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) { setPage(result); setLoadError(""); setPageKey(key); setPageFilter(filter); }
    }).catch((error) => {
      if (!controller.signal.aborted) { setPage(emptyPage); setLoadError(explain(error)); setPageKey(key); setPageFilter(filter); }
    });
    return () => controller.abort();
  }, [filter, key]);
  const loadMore = useCallback(async () => {
    if (!active || !cursor || moreRequest.current) return;
    const controller = new AbortController();
    moreRequest.current = controller;
    setPagination({ page });
    try {
      const next = new URLSearchParams(filter); next.set("cursor", cursor);
      const result = await notesRequest<NotesPage>(`?${next}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const seen = new Set(page.items.map((note) => note.id));
      setPage({ ...result, items: [...page.items, ...result.items.filter((note) => !seen.has(note.id))] });
      setPagination(undefined);
    } catch (error) {
      if (controller.signal.aborted) return;
      moreRequest.current = null;
      setPagination({ page, error: explain(error) });
    }
  }, [active, cursor, filter, page]);
  useEffect(() => {
    const root = scrollRef.current;
    const marker = moreMarker.current;
    if (!active || !root || !marker || !cursor || more || moreError !== undefined || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      void loadMore();
    }, { root });
    observer.observe(marker);
    return () => observer.disconnect();
  }, [active, cursor, loadMore, more, moreError, scrollRef]);
  function changeComposeDialog(open: boolean) {
    if (open) setDraft((current) => current.preview ? { ...current, preview: false } : current);
    if (!open) setIgnoreTooltipFocus(true);
    const rect = launcher.current?.getBoundingClientRect();
    setComposeDialog((current) => rect?.width && rect.height
      ? { open, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : { ...current, open });
  }
  useEffect(() => {
    if (!ignoreTooltipFocus) return;
    const timer = setTimeout(() => setIgnoreTooltipFocus(false), 300);
    return () => clearTimeout(timer);
  }, [ignoreTooltipFocus]);
  function stopTimelineRequests() {
    if (listRequest.current?.filter === filter) listRequest.current.controller.abort();
    moreRequest.current?.abort(); moreRequest.current = null;
    setPagination(undefined);
  }
  function hideNote(id: number, settings?: Partial<Pick<Note, "passwordMode" | "accessHint">>) {
    stopTimelineRequests();
    setPage((current) => ({ ...current, items: search ? current.items.filter((item) => item.id !== id)
      : current.items.map((item) => item.id === id
        ? { ...item, body: "", attachments: [], truncated: false, locked: true, ...settings } : item) }));
    if (reader?.id === id) setReaderOpen(false);
  }
  function openAccessDialog(note: Note, mode: NoteAccessAction, trigger = activeMenu.current?.querySelector<HTMLButtonElement>(".notes-icon") ?? null) {
    setAccessTarget({ mode, note, trigger });
    setMenu(undefined); setListError("");
  }
  async function submitAccess(value: string, hint?: string) {
    if (!accessTarget) return;
    const { mode, note: { id } } = accessTarget;
    const headers = { "Content-Type": "application/json" };
    if (mode === "unlock") {
      const unlocked = await notesRequest<NotesPage["items"][number]>(`/${id}/unlock`, {
        method: "POST", headers, body: JSON.stringify({ password: value }),
      });
      stopTimelineRequests();
      setPage((current) => ({ ...current, items: current.items.map((item) => item.id === id ? unlocked : item) }));
      setNotice("笔记已解锁");
      return;
    }
    if (mode === "relock") {
      const result = await notesRequest<Pick<Note, "accessHint">>(`/${id}/lock`, {
        method: "POST", headers, body: JSON.stringify({ accessHint: value }),
      });
      hideNote(id, result);
    } else {
      const result = await notesRequest<Pick<Note, "passwordMode" | "accessHint">>(`/${id}/access`, {
        method: "PATCH", headers, body: JSON.stringify({ action: mode, accessPassword: value, accessHint: mode === "protect" ? hint : undefined }),
      });
      hideNote(id, result);
    }
    setNotice(mode === "change" ? "访问密码已更新，笔记已锁定" : mode === "protect" ? "笔记已加密并锁定" : "笔记已锁定");
    if (search) setCalendarRevision((value) => value + 1);
  }
  function saved(isEdit: boolean, result: NoteSaveResult) {
    if (isEdit && result.locked) {
      const password = edit?.draft.accessPassword;
      hideNote(result.id, { passwordMode: password === "" ? "login" : "custom", accessHint: result.accessHint });
    }
    if (isEdit) {
      setEdit(undefined); setNotice("笔记已更新");
    } else {
      setDraft(emptyNoteDraft); setQuery(""); setSearch(""); setSelected(null); setNotice("笔记已保存");
    }
    onChange();
  }
  function cancelEdit(id: number) {
    setEdit(undefined);
    requestAnimationFrame(() => timelineRef.current?.querySelector<HTMLButtonElement>(`[data-note-id="${id}"] .notes-note-actions > button`)?.focus({ preventScroll: true }));
  }
  function revealNoteInTimeline(id: number) {
    const container = scrollRef.current;
    const target = timelineRef.current?.querySelector<HTMLElement>(`[data-note-id="${id}"]`);
    if (!container || !target) return;
    const reduceMotion = document.documentElement.dataset.motion === "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const panel = container.getBoundingClientRect();
    const item = target.getBoundingClientRect();
    const origin = container.scrollTop;
    const top = origin + item.top - panel.top - 12;
    const distance = Math.abs(top - origin);
    const smooth = !reduceMotion && distance >= 2;
    container.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
    noteScanClear.current?.();
    setNoteScanId(null);
    if (reduceMotion) {
      noteScanClear.current = undefined;
      return;
    }
    const token = ++noteScanToken.current;
    let frame = 0;
    let timer = 0;
    let fallback = 0;
    let played = false;
    let idle = 0;
    let last = origin;
    const play = (force = false) => {
      if (played || token !== noteScanToken.current) return;
      const current = container.scrollTop;
      const arrived = Math.abs(current - top) < 2;
      const mostlyDone = Math.abs(current - origin) >= distance * 0.92;
      if (smooth && !force && !arrived && !mostlyDone) return;
      played = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
      container.removeEventListener("scrollend", onScrollEnd);
      frame = requestAnimationFrame(() => {
        if (token !== noteScanToken.current) return;
        setNoteScanId(id);
        timer = window.setTimeout(() => {
          if (token !== noteScanToken.current) return;
          setNoteScanId(null);
        }, 900);
      });
    };
    const onScrollEnd = () => play(false);
    noteScanClear.current = () => {
      played = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      window.clearTimeout(fallback);
      container.removeEventListener("scrollend", onScrollEnd);
    };
    if (!smooth) {
      play();
      return;
    }
    const watch = () => {
      if (token !== noteScanToken.current) return;
      const current = container.scrollTop;
      const delta = Math.abs(current - last);
      last = current;
      if (delta > 0.5) idle = 0;
      else idle += 1;
      const arrived = Math.abs(current - top) < 2;
      const mostlyDone = Math.abs(current - origin) >= distance * 0.92;
      if (arrived || (mostlyDone && idle >= 3)) {
        play();
        return;
      }
      frame = requestAnimationFrame(watch);
    };
    container.addEventListener("scrollend", onScrollEnd);
    fallback = window.setTimeout(() => play(true), 1400);
    frame = requestAnimationFrame(watch);
  }

  async function openNote(id: number, action: "edit" | "read") {
    if (opening !== undefined || saving !== undefined) return;
    setMenu(undefined); setListError("");
    if (action === "edit" && edit && !window.confirm("打开另一篇笔记会丢弃当前未保存的内容，继续吗？")) return;
    setOpening(id);
    try {
      const note = await notesRequest<Note>(`/${id}`);
      if (action === "read") { setReader(note); setReaderOpen(true); return; }
      setEdit({ note, draft: { body: note.body, title: note.title, attachments: note.attachments.map((item) => ({ ...item, kind: "note" })), preview: false } });
      setEditSession((value) => value + 1);
      setNotice("");
    } catch (error) {
      if (error instanceof ApiError && error.code === "NOTE_LOCKED") toast.warning(explain(error));
      else setListError(explain(error));
    }
    finally { setOpening(undefined); }
  }
  async function organizeNote(note: Note, action: "pin" | "archive") {
    if (saving !== undefined || opening !== undefined || organizing) return;
    const change = action === "pin" ? { pinned: !note.pinned } : { archived: note.archivedAt === null };
    const discardDraft = "archived" in change && change.archived && edit?.note.id === note.id;
    if (discardDraft && !window.confirm("归档这篇笔记会丢弃未保存的修改，继续吗？")) return;
    setOrganizing(true); setListError(""); setNotice("");
    try {
      await notesRequest(`/${note.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
      if (discardDraft) setEdit(undefined);
      if (mobileToolsTrigger.current?.getClientRects().length) mobileToolsTrigger.current.focus({ preventScroll: true });
      else archiveToggle.current?.focus();
      setMenu(undefined);
      setNotice("pinned" in change ? (change.pinned ? "笔记已置顶" : "已取消置顶") : (change.archived ? "笔记已归档" : "笔记已恢复"));
      onChange();
    } catch (error) {
      if (error instanceof ApiError && error.code === "NOTE_LOCKED") toast.warning(explain(error));
      else setListError(explain(error));
    }
    finally { setOrganizing(false); }
  }
  function toggleArchive() {
    setArchived(!archived); setMenu(undefined); setListError(""); setNotice("");
    setQuery(""); setSearch(""); setSelected(null);
  }
  async function removeNote() {
    if (deleteTarget === undefined || deleting) return;
    setDeleting(true); setDeleteError("");
    try {
      await notesRequest(`/${deleteTarget}`, { method: "DELETE" });
      if (edit?.note.id === deleteTarget) setEdit(undefined);
      setDeleteTarget(undefined); onChange(); setNotice("笔记已删除");
    } catch (error) { setDeleteError(explain(error)); }
    finally { setDeleting(false); }
  }
  // Lock a card without prompting: reuse the note's existing access hint.
  async function lockNoteDirectly(note: Note) {
    if (saving !== undefined || opening !== undefined || organizing) return;
    setOrganizing(true); setListError(""); setNotice("");
    try {
      const result = await notesRequest<Pick<Note, "accessHint">>(`/${note.id}/lock`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessHint: note.accessHint ?? "" }),
      });
      hideNote(note.id, result);
      setNotice("笔记已锁定");
    } catch (error) {
      if (error instanceof ApiError && error.code === "NOTE_LOCKED") toast.info(explain(error));
      else setListError(explain(error));
    } finally { setOrganizing(false); }
  }
  async function reorderNotes(ids: number[]) {
    if (organizing) return;
    const byId = new Map(page.items.map(note => [note.id, note]));
    const items = ids.map(id => byId.get(id)!);
    setPage({ ...page, items });
    setOrganizing(true);
    try {
      // Locked notes are skipped server-side, so one request can update the whole page.
      await reorderNotesRequest(ids);
    } catch (error) {
      setPage(current => current.items === items ? page : current);
      toast.error(explain(error));
    } finally {
      setOrganizing(false);
      onChange();
    }
  }

  // A same-filter refresh should not collapse the timeline and reset its scroll position.
  const loading = filter !== pageFilter || (!!loadError && key !== pageKey);
  let priorDay = ""; let priorPinned = false;
  const actionBusy = saving !== undefined || opening !== undefined || organizing;
  const newComposerProps = {
    draft, onDraftChange: setDraft, busy: actionBusy, saving: saving === "new",
    onSavingChange: (value: boolean) => setSaving(value ? "new" : undefined),
  };
  const archiveLabel = archived ? "返回随手记" : "归档";
  return <>
  {active && mobileToolsSlot && createPortal(<MobileNotesTools key={mobileToolsKey} triggerRef={mobileToolsTrigger} searchRef={mobileSearch}
    query={query} onQueryChange={setQuery} onSearch={(value) => setSearch(value.trim())} archived={archived} onArchive={toggleArchive}
    busy={actionBusy} selected={selected} onSelect={setSelected} calendarQuery={search} calendarVersion={version + calendarRevision} sort={sort} onSortChange={setSort} />, mobileToolsSlot)}
  {active && !loading && page.items.length > 0 && <NotePreviewIndex notes={page.items} scrollRef={scrollRef} timelineRef={timelineRef} notesRailRef={rail} viewMode={viewMode} onModeChange={setViewMode} wide={wide} onToggleWide={onToggleWide} onOpenNote={revealNoteInTimeline} />}
  <section className="notes-module" aria-label="随手记">
    <div className="notes-layout" data-archived={archived} data-view={viewMode}>
      <h1 className="notes-heading">{archived ? "已归档笔记" : "随手记"}</h1>
      <div className="notes-compose-slot" hidden={archived} ref={composerSlot}>
        <NoteComposer {...newComposerProps} onSaved={(result) => saved(false, result)} />
      </div>
      <aside ref={rail} className="notes-rail" aria-label="笔记工具">
        <Dialog open={active && !archived && composeDialog.open} onOpenChange={(open) => { if (saving !== "new") changeComposeDialog(open); }}>
          <div className="notes-rail-toolbar">
            {!archived && <Tooltip content="编辑笔记" side="bottom" ignoreFocus={ignoreTooltipFocus}><DialogTrigger asChild>
              <button ref={launcher} type="button" className="notes-compose-launcher" data-docked={docked} aria-label="编辑笔记" disabled={actionBusy}><Pencil size={15} aria-hidden="true" /></button>
            </DialogTrigger></Tooltip>}
            <div className="panel-search-actions">
              <ExpandableSearch ref={desktopSearch} subject="笔记" placeholder="搜索笔记…" value={query} maxLength={200} onValueChange={setQuery} triggerTooltip clearLabel="清空笔记搜索" onClear={() => { setQuery(""); setSearch(""); }} />
              <Popover.Root open={sortOpen} onOpenChange={setSortOpen}>
                <Tooltip content="排序" side="bottom"><Popover.Trigger asChild>
                  <Button type="button" variant="ghost" size="sm" aria-label="排序笔记" data-active={sort !== "updated" || undefined}><SortDesc size={15} aria-hidden="true" /></Button>
                </Popover.Trigger></Tooltip>
                <Popover.Portal>
                  <Popover.Content className="notes-sort-menu" aria-label="排序方式" align="end" sideOffset={5} collisionPadding={10}>
                    {sortOptions.map((option) => <button key={option} type="button" role="menuitem" data-selected={sort === option || undefined} onClick={() => { setSort(option); setSortOpen(false); }}>{sortLabels[option]}</button>)}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              <Tooltip content={archiveLabel} side="bottom"><Button ref={archiveToggle} type="button" variant="ghost" size="sm" aria-label={archiveLabel} disabled={actionBusy} onClick={toggleArchive}>{archived ? <ChevronLeft size={15} aria-hidden="true" /> : <Archive size={15} aria-hidden="true" />}</Button></Tooltip>
            </div>
          </div>
          <DialogContent className="notes-compose-dialog" overlayClassName="notes-compose-overlay"
            style={{ "--notes-launcher-x": `${composeDialog.x}px`, "--notes-launcher-y": `${composeDialog.y}px` } as CSSProperties}
            onOpenAutoFocus={(event) => {
              const field = event.target instanceof HTMLElement ? event.target.querySelector<HTMLElement>("textarea, .notes-preview") : null;
              if (field) { event.preventDefault(); field.focus({ preventScroll: true }); }
            }} onCloseAutoFocus={(event) => {
              event.preventDefault();
              const button = launcher.current;
              if (button?.offsetWidth && getComputedStyle(button).visibility === "visible") button.focus({ preventScroll: true });
              else rail.current?.querySelector<HTMLButtonElement>(".expandable-search-trigger")?.focus({ preventScroll: true });
            }}>
            <DialogHeader title="新建笔记" closeDisabled={saving === "new"} />
             <div className="notes-compose-body">
            <NoteComposer {...newComposerProps} onSaved={(result) => { changeComposeDialog(false); saved(false, result); }} />
            </div>
          </DialogContent>
        </Dialog>
        <NoteCalendar query={search} selected={selected} onSelect={setSelected} version={version + calendarRevision} archived={archived} />
        {page.items.length > 0 && <div className="notes-card-dock-wrap" data-hidden={viewMode !== "cards" ? "true" : undefined}><NoteCardDock className="notes-card-dock" notes={page.items} busy={actionBusy} onOpenNote={(id) => revealNoteInTimeline(id)} onTogglePin={(item) => { const note = page.items.find((n) => n.id === item.id); if (note) setUnpinNote(note); }} onToggleLock={(item, trigger) => { const note = page.items.find((n) => n.id === item.id); if (!note) return; if (note.locked) openAccessDialog(note, "unlock", trigger); else void lockNoteDirectly(note); }} onReorder={reorderNotes} /></div>}
      </aside>
      <p className="sr-only" role="status">{notice}</p>
      <section ref={timelineRef} className="notes-timeline" aria-label={archived ? "已归档笔记列表" : "笔记时间轴"} aria-busy={loading}>
        {selected && <div className="notes-timeline-filter"><span>{selected.label}</span><Button size="sm" variant="ghost" onClick={() => setSelected(null)}>清除日期</Button></div>}
        {listError && <p className="notes-error" role="alert">{listError}</p>}
        {loading ? <p className="notes-state" role="status"><Loader2 size={17} className="spin" />正在加载笔记…</p> : loadError ? <div className="notes-state" role="alert">{loadError}<Button size="sm" variant="ghost" onClick={() => setRetry(retry + 1)}>重试</Button></div>
          : !page.items.length && (archived || search || selected) ? <p className="notes-state">{search || selected ? "没有符合条件的笔记" : "还没有归档的笔记"}</p>
          : page.items.map((note, index) => {
            const date = new Date(note.updatedAt); const groupDate = sort === "created" ? new Date(note.createdAt) : date; const day = noteDayKey(groupDate);
            const hasBody = noteBodyPresent(note.body);
            const editing = !note.locked && edit?.note.id === note.id ? edit : undefined;
            const menuOpen = menu?.id === note.id;
            const newDay = (sort === "updated" || sort === "created") && (day !== priorDay || note.pinned !== priorPinned); priorDay = day; priorPinned = note.pinned;
            return <div key={note.id}>
              {newDay && <h2 className="notes-day"><time dateTime={day}>{dayLabel.format(groupDate)}</time></h2>}
              <article className={noteScanId === note.id ? "note-card note-card-scan" : "note-card"} data-note-id={note.id} tabIndex={-1}
                style={{ "--card-delay": `${Math.min(index % NOTES_PAGE_SIZE, 7) * 45}ms` } as CSSProperties}>
                <div className="note-card-heading"><div className="note-card-heading-main">{!editing && <div className="note-card-title-inline">{note.title || noteTitle(note.body)}</div>}{!editing && <div className="note-card-meta"><time dateTime={date.toISOString()}>{noteTimeLabel(date)}</time>{note.pinned && <Tooltip content="取消置顶"><button type="button" className="note-pinned" aria-label="取消置顶" disabled={actionBusy} onClick={() => void organizeNote(note, "pin")}><Pin size={12} aria-hidden="true" />置顶</button></Tooltip>}{note.passwordMode && !note.locked && <span className="note-unlocked-label"><LockKeyholeOpen size={13} aria-hidden="true" />已解锁</span>}</div>}</div>{!editing && !note.locked && <div className="notes-note-actions" ref={menuOpen ? activeMenu : undefined}>
                  <Popover.Root open={menuOpen} onOpenChange={(open) => {
                    if (open) setMenu({ id: note.id, boundary: scrollRef.current });
                    else setMenu((current) => current?.id === note.id ? undefined : current);
                  }}>
                    <Popover.Trigger className="notes-icon" aria-label="笔记操作"><Ellipsis size={19} aria-hidden="true" /></Popover.Trigger>
                    <Popover.Portal>
                      <Popover.Content className={archived ? "notes-actions-menu is-compact" : "notes-actions-menu"} aria-label="笔记操作选项" align="end" sideOffset={5} collisionPadding={10} collisionBoundary={menu?.boundary ?? undefined} hideWhenDetached>
                        {!archived && <>
                          <button type="button" disabled={actionBusy} onClick={() => void openNote(note.id, "edit")}><Pencil size={15} />编辑</button>
                          {!note.pinned && <button type="button" disabled={actionBusy} onClick={() => void organizeNote(note, "pin")}><Pin size={15} />置顶</button>}
                        </>}
                        <button type="button" disabled={actionBusy} onClick={() => void organizeNote(note, "archive")}>{archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}{archived ? "恢复" : "归档"}</button>
                        {(note.passwordMode || !archived) && <div className="notes-access-actions">
                          {note.passwordMode ? <>
                            <button type="button" aria-haspopup="dialog" disabled={actionBusy} onClick={() => openAccessDialog(note, "relock")}><LockKeyhole size={15} aria-hidden="true" />锁定</button>
                            <button type="button" aria-haspopup="dialog" disabled={actionBusy} onClick={() => openAccessDialog(note, "change")}><KeyRound size={15} aria-hidden="true" />改密</button>
                          </> : <button type="button" aria-haspopup="dialog" disabled={actionBusy} onClick={() => openAccessDialog(note, "protect")}><LockKeyhole size={15} aria-hidden="true" />加密</button>}
                        </div>}
                        {!archived && <button type="button" disabled={actionBusy} onClick={() => { setShareDialogNoteId(note.id); setMenu(undefined); }}><Link size={15} aria-hidden="true" />分享</button>}
                        <button type="button" disabled={actionBusy} onClick={() => { setDeleteTarget(note.id); setDeleteError(""); setMenu(undefined); }}><Trash2 size={15} />删除</button>
                      </Popover.Content>
                    </Popover.Portal>
                  </Popover.Root>
                </div>}</div>
                {note.locked ? <div className="notes-locked-placeholder">
                  <span id={`note-lock-label-${note.id}`}><LockKeyhole size={17} aria-hidden="true" />
                    {note.accessHint ? <><span className="sr-only">笔记已锁定，提示：</span><span className="notes-lock-hint">{note.accessHint}</span></> : "笔记已锁定"}
                  </span>
                  <Button className="notes-unlock-button" size="sm" variant="secondary" aria-haspopup="dialog" aria-describedby={`note-lock-label-${note.id}`} disabled={actionBusy}
                    onClick={(event) => openAccessDialog(note, "unlock", event.currentTarget)}>解锁笔记</Button>
                </div> : editing ? <NoteComposer key={editSession} draft={editing.draft} edit={{ id: note.id, revision: editing.note.updatedAt, passwordMode: editing.note.passwordMode }}
                  busy={actionBusy} saving={saving === note.id} onSavingChange={(value) => setSaving(value ? note.id : undefined)}
                  onDraftChange={(update) => setEdit((current) => current?.note.id === note.id ? { ...current, draft: update(current.draft) } : current)}
                  onSaved={(result) => saved(true, result)} onCancel={() => cancelEdit(note.id)} /> : <>
                  {hasBody && <NoteMarkdown body={note.body} truncated={note.truncated} />}
                  {note.truncated && <Button className="notes-read-more" size="sm" variant="ghost" disabled={actionBusy} onClick={() => void openNote(note.id, "read")}>{opening === note.id ? "正在打开…" : "查看全文"}</Button>}
                  {note.attachments.length > 0 && <NoteAttachmentList files={note.attachments} href={(id) => noteAttachmentUrl(note.id, id)} standaloneMedia={!hasBody && !note.truncated} />}
                </>}
              </article>
            </div>;
          })}
        {cursor && <div ref={moreMarker} className="notes-pagination">
          <p className="sr-only" role="status">{more ? "正在加载更多笔记…" : ""}</p>
          {moreError !== undefined && <p className="notes-error" role="alert">{moreError}</p>}
          <Button className="notes-more" size="sm" variant="secondary" disabled={more} onClick={() => void loadMore()}>{more ? "正在加载…" : moreError !== undefined ? "重试加载" : "加载更多"}</Button>
        </div>}
      </section>
    </div>
    {accessTarget && <NotePasswordDialog mode={accessTarget.mode} currentMode={accessTarget.note.passwordMode} currentHint={accessTarget.note.accessHint ?? ""}
      trigger={accessTarget.trigger} onClose={() => setAccessTarget(undefined)} onSubmit={submitAccess} />}
    {shareDialogNoteId !== null && <NoteShareDialog noteId={shareDialogNoteId} open onClose={() => setShareDialogNoteId(null)} />}
    <Dialog open={readerOpen} onOpenChange={setReaderOpen}><DialogContent className="notes-read-dialog"><DialogHeader title={reader ? reader.title || noteTitle(reader.body) : "笔记全文"} /><div className="notes-read-body">{reader && <NoteMarkdown body={reader.body} />}</div></DialogContent></Dialog>
    <Dialog open={deleteTarget !== undefined} onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(undefined); }}><DialogContent><DialogHeader title="删除笔记？" description="正文和关联附件会一起删除，无法撤销。" />{deleteError && <p className="notes-error" role="alert">{deleteError}</p>}<div className="notes-delete-actions"><Button variant="secondary" disabled={deleting} onClick={() => setDeleteTarget(undefined)}>取消</Button><Button variant="destructive" disabled={deleting} onClick={() => void removeNote()}>{deleting ? "正在删除" : "删除笔记"}</Button></div></DialogContent></Dialog>
    <Dialog open={unpinNote !== undefined} onOpenChange={(open) => { if (!open) setUnpinNote(undefined); }}><DialogContent><DialogHeader title="取消置顶？" description="这篇笔记将不再置顶显示。" /><div className="notes-delete-actions"><Button variant="secondary" onClick={() => setUnpinNote(undefined)}>取消</Button><Button disabled={actionBusy} onClick={() => { const target = unpinNote; setUnpinNote(undefined); if (target) void organizeNote(target, "pin"); }}>取消置顶</Button></div></DialogContent></Dialog>
  </section>
  </>;
}
