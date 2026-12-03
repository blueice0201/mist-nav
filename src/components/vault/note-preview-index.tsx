"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ArrowUpToLine, LayoutGrid, List, MoveHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";
import { NOTES_PAGE_SIZE, noteBodyPresent, notePreviewTimeLabel, noteTitle } from "@/lib/notes";
import { Tooltip } from "@/components/ui/tooltip";
import { NoteMarkdown } from "./note-content";
import type { NoteCardItem } from "./note-card-dock";

type Preview = { id: number; source: "hover" | "focus" };
export type ViewMode = "lines" | "cards";
const mobileViewport = "(max-width: 760px)";
const scrollIdleDelay = 450;

// Find the nearby cards in timeline order, then choose the visible one nearest the reading line.
function readingNoteIndex(cards: HTMLElement[], viewport: DOMRect, atEnd: boolean) {
  const middle = (viewport.top + viewport.bottom) / 2;
  const visible = (rect: DOMRect) => rect.bottom > viewport.top && rect.top < viewport.bottom;
  const last = cards.at(-1);
  if (atEnd && last && visible(last.getBoundingClientRect())) return cards.length - 1;

  let start = 0;
  let end = cards.length;
  while (start < end) {
    const index = (start + end) >>> 1;
    if (cards[index].getBoundingClientRect().bottom < middle) start = index + 1;
    else end = index;
  }
  let closest = -1;
  let distance = Infinity;
  for (const index of [start - 1, start]) {
    const rect = cards[index]?.getBoundingClientRect();
    if (!rect || !visible(rect)) continue;
    const gap = Math.max(0, rect.top - middle, middle - rect.bottom);
    if (gap < distance) { closest = index; distance = gap; }
  }
  return closest;
}

export function NotePreviewIndex({ notes, scrollRef, timelineRef, notesRailRef, viewMode, onModeChange, wide, onToggleWide, onOpenNote }: {
  notes: NoteCardItem[];
  viewMode: ViewMode;
  onModeChange: (mode: ViewMode) => void;
  wide: boolean;
  onToggleWide: () => void;
  onOpenNote: (id: number) => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  timelineRef: RefObject<HTMLElement | null>;
  notesRailRef: RefObject<HTMLElement | null>;
}) {
  const [preview, setPreview] = useState<Preview>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const baseId = useId();
  const railRef = useRef<HTMLElement>(null);
  const ticksRef = useRef<HTMLDivElement>(null);
  const [canScroll, setCanScroll] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [rightPreviewWidth, setRightPreviewWidth] = useState<number>();
  const firstIndex = Math.max(0, Math.min(Math.floor(currentIndex / NOTES_PAGE_SIZE) * NOTES_PAGE_SIZE, notes.length - NOTES_PAGE_SIZE));
  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const mobile = window.matchMedia(mobileViewport);
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const hide = () => {
      clearTimeout(idleTimer);
      idleTimer = undefined;
      setScrolling(false);
      setPreview(undefined);
    };
    const reveal = () => {
      if (!mobile.matches) return;
      if (idleTimer === undefined) setScrolling(true);
      clearTimeout(idleTimer);
      idleTimer = setTimeout(hide, scrollIdleDelay);
    };
    const resetOnResize = () => { if (idleTimer !== undefined) hide(); };
    scroll.addEventListener("scroll", reveal, { passive: true });
    mobile.addEventListener("change", resetOnResize);
    return () => {
      clearTimeout(idleTimer);
      scroll.removeEventListener("scroll", reveal);
      mobile.removeEventListener("change", resetOnResize);
    };
  }, [scrollRef]);

  useEffect(() => {
    const scroll = scrollRef.current;
    const timeline = timelineRef.current;
    const rail = railRef.current;
    const notesRail = notesRailRef.current;
    if (!scroll || !timeline || !rail) return;
    const mobile = window.matchMedia(mobileViewport);
    const cards = Array.from(timeline.querySelectorAll<HTMLElement>(".note-card"));
    let frame = 0;
    const update = () => {
      frame = 0;
      const viewport = scroll.getBoundingClientRect();
      if (mobile.matches) {
        rail.style.insetInlineEnd = "";
        rail.style.insetBlockStart = "";
        setRightPreviewWidth(undefined);
      } else {
        const gutter = viewport.right - timeline.getBoundingClientRect().right;
        // Leave the fixed calendar usable; on short windows put the index in the outer gutter.
        // Anchor below the calendar (not the whole rail) so the index and its
        // back-to-top button stay put when the card dock expands in card mode.
        const calendar = notesRail && getComputedStyle(notesRail).position === "sticky" ? notesRail.querySelector<HTMLElement>(".notes-calendar") : null;
        const railBottom = calendar ? calendar.getBoundingClientRect().bottom : 0;
        const useOuterGutter = railBottom > viewport.bottom - 126;
        const inset = useOuterGutter ? 3 : Math.max(3, gutter - rail.offsetWidth - 30);
        rail.style.insetInlineEnd = `${inset}px`;
        rail.style.insetBlockStart = railBottom && !useOuterGutter
          ? `${railBottom - (rail.offsetParent?.getBoundingClientRect().top ?? 0) + 10}px` : "";
        setRightPreviewWidth(inset > 150 ? Math.floor(inset - 12) : undefined);
      }
      const maxScroll = scroll.scrollHeight - scroll.clientHeight;
      const offset = scroll.scrollTop;
      setCanScroll(maxScroll > 0);
      setCurrentIndex(cards.length && offset <= 1 ? 0 : readingNoteIndex(cards, viewport, maxScroll - offset <= 1));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resize = new ResizeObserver(schedule);
    resize.observe(scroll);
    resize.observe(timeline);
    if (notesRail) resize.observe(notesRail);
    if (timeline.parentElement) resize.observe(timeline.parentElement);
    scroll.addEventListener("scroll", schedule, { passive: true });
    mobile.addEventListener("change", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      scroll.removeEventListener("scroll", schedule);
      mobile.removeEventListener("change", schedule);
    };
  }, [notes, scrollRef, timelineRef, notesRailRef]);

  useEffect(() => {
    const ticks = ticksRef.current;
    if (!ticks || ticks.scrollHeight <= ticks.clientHeight) return;
    const marker = ticks.querySelector('[aria-current="location"]');
    if (!marker) return;
    const view = ticks.getBoundingClientRect();
    const item = marker.getBoundingClientRect();
    if (item.top < view.top) ticks.scrollTop += item.top - view.top;
    else if (item.bottom > view.bottom) ticks.scrollTop += item.bottom - view.bottom;
  }, [currentIndex, firstIndex, canScroll, viewMode]);

  function show(id: number, source: Preview["source"]) {
    clearTimeout(timer.current);
    setPreview({ id, source });
  }
  function close(id: number, source?: Preview["source"]) {
    setPreview((current) => current?.id === id && (!source || current.source === source) ? undefined : current);
  }
  function leave(id: number) {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => close(id, "hover"), 160);
  }

  function backToTop() {
    clearTimeout(timer.current);
    setPreview(undefined);
    const reduceMotion = document.documentElement.dataset.motion === "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scrollRef.current?.scrollTo({ top: 0, behavior: reduceMotion ? "instant" : "smooth" });
  }

  return <>
  <nav ref={railRef} className="note-preview-index" data-scrolling={scrolling} data-view={viewMode} aria-label="笔记预览索引">
    <div ref={ticksRef} className="note-preview-ticks" data-hidden={viewMode !== "lines" ? "true" : undefined}>
      {notes.slice(firstIndex, firstIndex + NOTES_PAGE_SIZE).map(({ id, title, body, updatedAt, locked, accessHint }, offset) => {
        const index = firstIndex + offset;
        const open = preview?.id === id;
        const previewId = `${baseId}-${id}`;
        const time = new Date(updatedAt);
        const displayTitle = title || noteTitle(body) || "无标题笔记";
        return <Popover.Root key={id} open={open} onOpenChange={(next) => { if (!next) close(id); }}>
          <Popover.Anchor asChild>
            <button type="button" className="note-preview-tick" data-active={open}
              aria-label={locked ? `第 ${index + 1} 篇笔记已锁定` : `预览第 ${index + 1} 篇笔记`} aria-current={index === currentIndex ? "location" : undefined} aria-describedby={open ? previewId : undefined}
              onPointerEnter={(event) => { if (event.pointerType === "mouse") show(id, "hover"); }}
              onPointerLeave={(event) => { if (event.pointerType === "mouse") leave(id); }}
              onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) show(id, "focus"); }}
              onBlur={() => close(id, "focus")}
              onClick={() => {
                clearTimeout(timer.current);
                setPreview(undefined);
                onOpenNote(id);
              }}>
              <span aria-hidden="true" />
            </button>
          </Popover.Anchor>
          <Popover.Portal>
            <Popover.Content id={previewId} role="tooltip" className="note-preview-popover" side={rightPreviewWidth ? "right" : "left"} sideOffset={6} style={{ maxWidth: rightPreviewWidth }}
              collisionPadding={12} onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => event.preventDefault()}
              onPointerDownOutside={(event) => {
                if (event.target instanceof Element && event.target.closest(".note-preview-tick")) event.preventDefault();
              }}
              onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={(event) => { if (event.pointerType === "mouse") leave(id); }}>
              <header className="note-preview-head">
                <span className="note-preview-title" title={displayTitle}>{displayTitle}</span>
                <time className="note-preview-time" dateTime={time.toISOString()}>{notePreviewTimeLabel(time)}</time>
              </header>
              {locked ? <p className="notes-muted notes-lock-preview">{accessHint ?? "笔记已锁定"}</p> : noteBodyPresent(body) ? <NoteMarkdown body={body} textOnly /> : <p className="notes-muted">无文字</p>}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>;
      })}
    </div>
    {canScroll && <div className="note-preview-top-dock"><Tooltip content="回到顶部" side="top"><button type="button" className="note-preview-top" aria-label="回到顶部" onClick={backToTop}>
      <ArrowUpToLine size={20} strokeWidth={1.8} aria-hidden="true" />
    </button></Tooltip></div>}
  </nav>
  <div className="note-preview-toggle-dock">
    <Tooltip content="超宽显示" side="top"><button type="button" className={cn("note-preview-toggle", wide && "wide-active")} aria-label="超宽显示" aria-pressed={wide} onClick={onToggleWide}>
      <MoveHorizontal size={18} strokeWidth={1.8} aria-hidden="true" />
    </button></Tooltip>
    <Tooltip content={viewMode === "cards" ? "极简模式" : "卡片模式"} side="top"><button type="button" className="note-preview-toggle" data-mode={viewMode} aria-label={viewMode === "cards" ? "极简模式" : "卡片模式"} aria-pressed={viewMode === "cards"} onClick={() => onModeChange(viewMode === "cards" ? "lines" : "cards")}>
      {viewMode === "cards" ? <List size={18} strokeWidth={1.8} aria-hidden="true" /> : <LayoutGrid size={18} strokeWidth={1.8} aria-hidden="true" />}
    </button></Tooltip>
  </div>
  </>;
}
