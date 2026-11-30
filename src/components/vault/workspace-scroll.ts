"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { groupSitesByCategory } from "@/lib/sites";
import { atScrollEdge, categoryAtScroll, idleScrollBoundary, pushScrollBoundary, type CategoryAnchor, type ScrollDirection, type WorkspaceModule } from "@/lib/workspace-scroll";

export type WorkspaceJump = { position: "top" | "bottom"; handoffDirection?: ScrollDirection } | { position: "category"; anchors: CategoryAnchor[] };

const categorySelector = "[data-site-category]";
const toolbarSelector = "[data-site-toolbar]";
const anchorInset = 12;
const sectionCategory = (section: HTMLElement): CategoryAnchor => section.dataset.siteCategory === "uncategorized" ? "uncategorized" : Number(section.dataset.siteCategory);
const maxScroll = (content: HTMLElement) => Math.max(0, content.scrollHeight - content.clientHeight);
const offsetIn = (section: HTMLElement, content: HTMLElement) => section.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;

export function useWorkspaceCategory(
  contentRef: RefObject<HTMLDivElement | null>, groups: ReturnType<typeof groupSitesByCategory> | null,
  jump: WorkspaceJump | null, rememberCategory: (category: CategoryAnchor | null) => void, showSiteToolbar: boolean,
) {
  const [visible, setVisible] = useState<CategoryAnchor | null>(null);
  const manualSelection = useRef<{ category: CategoryAnchor; top: number } | null>(null);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || !jump) return;
    // Empty parent groups have no section; use the first rendered section in their subtree.
    const anchor = jump.position === "category"
      ? content.querySelector<HTMLElement>(jump.anchors.map((category) => `[data-site-category="${category}"]`).join(","))
      : null;
    const toolbarHeight = content.querySelector<HTMLElement>(toolbarSelector)?.offsetHeight ?? 0;
    content.scrollTop = jump.position === "bottom" ? maxScroll(content) : anchor ? offsetIn(anchor, content) - toolbarHeight - anchorInset : 0;
    // At the bottom (or on short lists) a section may not be able to reach the top.
    manualSelection.current = anchor ? { category: sectionCategory(anchor), top: content.scrollTop } : null;

    if (jump.position !== "category" && jump.handoffDirection && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const animation = content.animate([
        { opacity: .55, transform: `translateY(${jump.handoffDirection * 24}px)` },
        { opacity: 1, transform: "translateY(0)" },
      ], { duration: 260, easing: "cubic-bezier(.22, 1, .36, 1)" });
      return () => animation.cancel();
    }
  }, [contentRef, jump]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || !showSiteToolbar) return;
    const toolbar = content.querySelector<HTMLElement>(toolbarSelector);
    const toolbarAnchor = content.querySelector<HTMLElement>("[data-site-toolbar-anchor]");
    if (!toolbar || !toolbarAnchor) return;
    const results = content.querySelector<HTMLElement>("[data-site-results]");
    const sections = Array.from(content.querySelectorAll<HTMLElement>(categorySelector));
    let frame = 0;
    function sync() {
      frame = 0;
      if (!content || !toolbar || !toolbarAnchor) return;
      const top = content.scrollTop;
      const viewportTop = content.getBoundingClientRect().top;
      const isSticky = !atScrollEdge(top) && toolbarAnchor.getBoundingClientRect().bottom <= viewportTop + .5;
      const toolbarHeight = toolbar.offsetHeight;
      if (results) {
        // Hide results behind the sticky controls without painting a background over the workspace.
        const overlap = isSticky ? viewportTop + toolbarHeight - results.getBoundingClientRect().top : 0;
        results.style.clipPath = overlap > 0 ? `inset(${overlap}px -24px -24px)` : "";
      }
      if (!groups) return;
      const manual = manualSelection.current;
      if (manual && Math.abs(manual.top - top) < 1 && sections.some((section) => section.dataset.siteCategory === String(manual.category))) {
        setVisible(manual.category);
        rememberCategory(manual.category);
        return;
      }
      manualSelection.current = null;
      // Categories pass the toolbar edge, not the scroller edge.
      const anchors = sections.map((section) => ({
        category: sectionCategory(section),
        offset: offsetIn(section, content) - toolbarHeight,
      }));
      const category = categoryAtScroll(top, maxScroll(content), anchors);
      setVisible(category);
      // At the default top, leave the search and pinned sites visible on reload.
      rememberCategory(atScrollEdge(top) ? null : category);
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(sync); }
    function syncToolbar() {
      if (!content || !toolbar) return;
      content.style.scrollPaddingBlockStart = `${toolbar.offsetHeight + anchorInset}px`;
    }
    const resize = new ResizeObserver(() => { syncToolbar(); schedule(); });
    syncToolbar();
    resize.observe(toolbar);
    if (results) resize.observe(results);
    resize.observe(content);
    for (const section of sections) resize.observe(section);
    content.addEventListener("scroll", schedule, { passive: true });
    sync();
    return () => {
      content.style.removeProperty("scroll-padding-block-start");
      results?.style.removeProperty("clip-path");
      content.removeEventListener("scroll", schedule);
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [contentRef, groups, jump, rememberCategory, showSiteToolbar]);

  const first = groups?.[0];
  return groups?.some((group) => (group.category?.id ?? "uncategorized") === visible) ? visible : first ? first.category?.id ?? "uncategorized" : null;
}

export function useWorkspaceHandoff(
  contentRef: RefObject<HTMLDivElement | null>, gutterRef: RefObject<HTMLDivElement | null>,
  previous: WorkspaceModule | null, next: WorkspaceModule | null, jump: WorkspaceJump | null,
  onHandoff: (destination: WorkspaceModule, direction: ScrollDirection) => void,
) {
  useEffect(() => {
    const gutter = gutterRef.current;
    const view = contentRef.current;
    if (!gutter || !view) return;
    const content = view;
    let boundary = idleScrollBoundary;
    let armedDirection: ScrollDirection | null = null;
    let frame = 0;
    let lastDirection: ScrollDirection | null = null;
    let scrollTop = content.scrollTop;
    let touch: { id: number; x: number; y: number; atTop: boolean; atBottom: boolean; armed: ScrollDirection | null } | null = null;
    const destinationFor = (direction: ScrollDirection) => direction === 1 ? next : previous;
    const distance = (direction: ScrollDirection) => direction === 1 ? maxScroll(content) - content.scrollTop : content.scrollTop;
    const blocked = () => !!document.querySelector('[role="dialog"][data-state="open"]');

    // An editor or an inner scroll region (e.g. a long Markdown preview) owns its gestures.
    function inNestedScroller(target: EventTarget | null) {
      for (let node = target instanceof HTMLElement ? target : target instanceof Element ? target.parentElement : null;
        node && node !== content; node = node.parentElement) {
        if (node.isContentEditable || node.matches("textarea, select")) return true;
        if (node.scrollHeight > node.clientHeight + 1 && /^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) return true;
      }
      return false;
    }
    function resetBoundary() {
      boundary = idleScrollBoundary;
      armedDirection = null;
      lastDirection = null;
    }
    function push(direction: ScrollDirection, reachingEdge: boolean, freshGesture?: boolean, armed = armedDirection) {
      if (frame) return;
      const destination = destinationFor(direction);
      const time = performance.now();
      const result = pushScrollBoundary({ ...boundary, armed: armed === direction }, {
        time, towardEdge: !!destination, atEdge: atScrollEdge(distance(direction)), reachingEdge, freshGesture,
      });
      boundary = result.boundary;
      armedDirection = boundary.armed ? direction : null;
      lastDirection = destination ? direction : null;
      if (result.advance && destination) frame = requestAnimationFrame(() => {
        frame = 0;
        if (!blocked()) onHandoff(destination, direction);
      });
    }
    function wheelDelta(event: WheelEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return 0;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? (parseFloat(getComputedStyle(content).lineHeight) || 16)
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? content.clientHeight : 1;
      return event.deltaY * unit;
    }
    function noteWheel(delta: number) {
      const direction = delta > 0 ? 1 : -1;
      push(direction, atScrollEdge(distance(direction) - Math.abs(delta)));
    }
    function contentWheel(event: WheelEvent) {
      const delta = wheelDelta(event);
      if (!delta) return;
      if (blocked() || inNestedScroller(event.target)) { resetBoundary(); return; }
      noteWheel(delta);
    }
    function gutterWheel(event: WheelEvent) {
      if (!event.cancelable) return;
      const delta = wheelDelta(event);
      if (!delta) return;
      if (blocked()) { resetBoundary(); return; }
      if (previous || next) noteWheel(delta);
      if (delta < 0 ? content.scrollTop <= 0 : content.scrollTop >= maxScroll(content)) return;
      event.preventDefault();
      content.scrollBy({ top: delta, behavior: "instant" });
    }
    function touchStart(event: TouchEvent) {
      const point = event.touches.length === 1 ? event.touches[0] : null;
      lastDirection = null;
      if (!point || blocked() || inNestedScroller(event.target)) { touch = null; resetBoundary(); return; }
      touch = { id: point.identifier, x: point.clientX, y: point.clientY, atTop: atScrollEdge(distance(-1)), atBottom: atScrollEdge(distance(1)), armed: armedDirection };
    }
    function touchEnd(event: TouchEvent) {
      const start = touch;
      touch = null;
      if (!start || blocked()) return;
      const point = Array.from(event.changedTouches).find((point) => point.identifier === start.id);
      if (!point) return;
      const delta = start.y - point.clientY;
      if (Math.abs(delta) < 32 || Math.abs(delta) <= Math.abs(start.x - point.clientX)) return;
      const direction = delta > 0 ? 1 : -1;
      push(direction, false, direction === 1 ? start.atBottom : start.atTop, start.armed);
    }
    function touchCancel() { touch = null; resetBoundary(); }
    function noteScroll() {
      const change = content.scrollTop - scrollTop;
      scrollTop = content.scrollTop;
      if (!change) return;
      if (armedDirection && !atScrollEdge(distance(armedDirection))) {
        boundary = { ...boundary, armed: false };
        armedDirection = null;
      }
      const direction = change > 0 ? 1 : -1;
      // Native scrolling can reach the edge after the last wheel or touch event.
      if (!frame && lastDirection === direction && atScrollEdge(distance(direction)) &&
        performance.now() - boundary.lastInput < 1200) {
        boundary = { ...boundary, armed: true };
        armedDirection = direction;
      }
    }

    // Preserve native, passive scrolling inside the workspace. Only the gutter forwards wheel deltas.
    gutter.addEventListener("wheel", gutterWheel, { passive: false });
    if (previous || next) {
      content.addEventListener("wheel", contentWheel, { passive: true });
      content.addEventListener("scroll", noteScroll, { passive: true });
      content.addEventListener("touchstart", touchStart, { passive: true });
      content.addEventListener("touchend", touchEnd, { passive: true });
      content.addEventListener("touchcancel", touchCancel, { passive: true });
    }
    return () => {
      cancelAnimationFrame(frame);
      gutter.removeEventListener("wheel", gutterWheel);
      content.removeEventListener("wheel", contentWheel);
      content.removeEventListener("scroll", noteScroll);
      content.removeEventListener("touchstart", touchStart);
      content.removeEventListener("touchend", touchEnd);
      content.removeEventListener("touchcancel", touchCancel);
    };
  }, [contentRef, gutterRef, previous, next, jump, onHandoff]);
}
