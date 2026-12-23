"use client";
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { Check, ChevronDown, Folder, GripVertical, Pencil, Plus, Trash2, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import type { Category, CategoryInput, CategoryPosition, VaultData } from "@/lib/types";
import { canReparentCategory, categoryPositions, compareWeigh, descendantIds, flattenCategories, moveCategory, type CategoryDrop } from "@/lib/categories";
import { categoryInput } from "@/lib/validation";
import { cn } from "@/lib/utils";
import { categoryIcons, DEFAULT_CATEGORY_ICON, type CategoryIconId } from "@/lib/category-icons";
import { CategoryIcon } from "./category-icon";

type Drag = { id: number; pointerId: number; startX: number; startY: number; x: number; y: number; active: boolean; drop: CategoryDrop | null };

export function CategoryDialog({ open, onOpenChange, data, onSave, onDelete, onReorder }: { open: boolean; onOpenChange: (value: boolean) => void; data: VaultData; onSave: (value: CategoryInput, id?: number) => Promise<void>; onDelete: (id: number) => Promise<void>; onReorder: (positions: CategoryPosition[]) => Promise<void> }) {
  const [editing, setEditing] = useState<number>();
  const [editorExpanded, setEditorExpanded] = useState(false);
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<CategoryIconId>(DEFAULT_CATEGORY_ICON);
  const [parentId, setParentId] = useState(""); const [weigh, setWeigh] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<Category>(); const [deleteOpen, setDeleteOpen] = useState(false); const [deleteError, setDeleteError] = useState("");
  const [preview, setPreview] = useState<Category[] | null>(null);
  const [draggingId, setDraggingId] = useState<number | null>(null); const [dropTarget, setDropTarget] = useState<CategoryDrop | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [hasMoreCategories, setHasMoreCategories] = useState(false);
  const dragRef = useRef<Drag | null>(null); const listRef = useRef<HTMLDivElement>(null); const nameRef = useRef<HTMLInputElement>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null); const editorToggleRef = useRef<HTMLButtonElement>(null);
  const scrollButtonRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const instructionsId = useId();
  const iconGroupId = useId();
  const editorId = useId();
  const categories = preview ?? data.categories;
  const entries = flattenCategories(categories);

  const observeList = useCallback((list: HTMLDivElement | null) => {
    listRef.current = list;
    if (!list) return;

    const updateScrollHint = () => {
      // scrollTop can be fractional while the heights are rounded.
      const canScrollDown = list.scrollHeight - list.clientHeight - list.scrollTop > 1;
      if (!canScrollDown && list.ownerDocument.activeElement === scrollButtonRef.current) {
        list.focus({ preventScroll: true });
      }
      setHasMoreCategories(canScrollDown);
    };

    const resizeObserver = new ResizeObserver(updateScrollHint);
    const contentObserver = new MutationObserver(updateScrollHint);
    resizeObserver.observe(list);
    contentObserver.observe(list, { childList: true });
    list.addEventListener("scroll", updateScrollHint, { passive: true });
    updateScrollHint();

    return () => {
      listRef.current = null;
      list.removeEventListener("scroll", updateScrollHint);
      contentObserver.disconnect();
      resizeObserver.disconnect();
    };
  }, []);

  function scrollCategoriesDown() {
    const list = listRef.current;
    if (!list) return;
    list.scrollBy({
      top: list.clientHeight * 0.8,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  function resetForm() { setEditing(undefined); setName(""); setParentId(""); setWeigh(""); setIcon(DEFAULT_CATEGORY_ICON); }
  function editCategory(category: Category) {
    setEditing(category.id); setEditorExpanded(true); setName(category.name); setIcon(category.icon);
    setParentId(category.parentId === null ? "" : String(category.parentId)); setWeigh(String(category.weigh)); setError("");
    requestAnimationFrame(() => nameRef.current?.focus());
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setError("");
    const parsed = categoryInput.safeParse({ name, icon, parentId: parentId ? Number(parentId) : null, weigh: weigh.trim() ? Number(weigh) : undefined });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    setBusy(true);
    try { await onSave(parsed.data, editing); resetForm(); }
    catch (err) { setError(err instanceof Error ? err.message : "保存失败"); } finally { setBusy(false); }
  }
  async function remove(id: number) {
    if (busy) return;
    setBusy(true); setDeleteError("");
    try { await onDelete(id); setDeleteOpen(false); if (editing === id) resetForm(); else if (parentId === String(id)) setParentId(""); }
    catch (err) { setDeleteError(err instanceof Error ? err.message : "删除失败"); } finally { setBusy(false); }
  }
  async function commitMove(id: number, drop: CategoryDrop) {
    if (busy) return;
    const next = moveCategory(categories, id, drop);
    if (next === categories || JSON.stringify(categoryPositions(next)) === JSON.stringify(categoryPositions(categories))) return;
    setPreview(next); setBusy(true); setError("");
    try {
      await onReorder(categoryPositions(next));
      const updated = next.find((category) => category.id === editing);
      if (updated) { setParentId(updated.parentId === null ? "" : String(updated.parentId)); setWeigh(String(updated.weigh)); }
      const moved = next.find((category) => category.id === id)!;
      setAnnouncement(`${moved.name}已移动到${next.find((category) => category.id === moved.parentId)?.name || "顶级分类"}，顺序已保存`);
    } catch (err) { setError(err instanceof Error ? err.message : "调整失败，请重试"); }
    finally { setPreview(null); setBusy(false); }
  }
  function cancelDrag() { dragRef.current = null; setDraggingId(null); setDropTarget(null); }
  const updateDrop = useCallback((x: number, y: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    const element = document.elementFromPoint(x, y);
    let next: CategoryDrop | null = null;
    if (element && listRef.current?.contains(element)) {
      const row = element.closest<HTMLElement>("[data-category-id]");
      if (row) {
        const id = Number(row.dataset.categoryId);
        if (!descendantIds(categories, drag.id).has(id)) {
          const box = row.getBoundingClientRect(); const ratio = (y - box.top) / box.height;
          const position = ratio < .25 ? "before" : ratio > .75 ? "after" : "inside";
          const parentId = position === "inside" ? id : categories.find((category) => category.id === id)!.parentId;
          if (canReparentCategory(categories, drag.id, parentId)) next = { id, position };
        }
      } else if (element.closest("[data-category-root]")) next = { id: null, position: "inside" };
    }
    drag.drop = next;
    setDropTarget((previous) => previous?.id === next?.id && previous?.position === next?.position ? previous : next);
  }, [categories]);
  useEffect(() => {
    if (draggingId === null) return;
    let frame: number;
    function scroll() {
      const drag = dragRef.current; const list = listRef.current;
      if (drag && list) {
        const box = list.getBoundingClientRect(); const before = list.scrollTop;
        if (drag.y < box.top + 30) list.scrollTop -= 6;
        else if (drag.y > box.bottom - 30) list.scrollTop += 6;
        if (before !== list.scrollTop) updateDrop(drag.x, drag.y);
      }
      frame = requestAnimationFrame(scroll);
    }
    frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [draggingId, updateDrop]);
  function startDrag(event: PointerEvent<HTMLButtonElement>, id: number) {
    if (busy || event.button !== 0) return;
    event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, active: false, drop: null };
  }
  function dragMove(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.x = event.clientX; drag.y = event.clientY;
    if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 5) { drag.active = true; setDraggingId(drag.id); }
    if (drag.active) { event.preventDefault(); updateDrop(drag.x, drag.y); }
  }
  function endDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    cancelDrag();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (drag.active && drag.drop) void commitMove(drag.id, drag.drop);
  }
  function keyboardMove(event: KeyboardEvent<HTMLButtonElement>, category: Category) {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Escape"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Escape") { cancelDrag(); return; }
    if (busy || draggingId !== null) return;
    const siblings = categories.filter((item) => item.parentId === category.parentId).sort(compareWeigh);
    const index = siblings.findIndex((item) => item.id === category.id);
    if (event.key === "ArrowUp" && index > 0) void commitMove(category.id, { id: siblings[index - 1].id, position: "before" });
    if (event.key === "ArrowDown" && index < siblings.length - 1) void commitMove(category.id, { id: siblings[index + 1].id, position: "after" });
    if (event.key === "ArrowRight" && index > 0) void commitMove(category.id, { id: siblings[index - 1].id, position: "inside" });
    if (event.key === "ArrowLeft" && category.parentId !== null) void commitMove(category.id, { id: category.parentId, position: "after" });
  }

  return <Dialog open={open} onOpenChange={(value) => { if (!busy && draggingId === null) onOpenChange(value); }}><DialogContent className="category-dialog" onEscapeKeyDown={(event) => { if (draggingId !== null) { event.preventDefault(); cancelDrag(); } }}>
    <DialogHeader title="整理分类" description="拖动左侧手柄调整顺序，放到分类中部可设为其子分类。调整后自动保存。" />
    <div className="category-dialog-body">
    <p id={instructionsId} className="sr-only">手柄支持鼠标和触屏拖动；键盘上下键调整同级顺序，右键移入前一个分类，左键提升一级，Escape 取消拖动。</p>
    <div id={listId} className="category-list" ref={observeList} tabIndex={-1} role="list" aria-label="分类层级与排序" aria-busy={busy}>
      {entries.length === 0 && <p className="field-help">还没有分类，在下方创建第一个。</p>}
      {entries.map(({ category, depth, path }) => <div role="listitem" key={category.id} data-category-id={category.id} className={cn("category-manage-row", draggingId === category.id && "is-dragging", dropTarget?.id === category.id && `drop-${dropTarget.position}`)} style={{ "--category-depth": Math.min(depth, 6) } as CSSProperties}>
        <button type="button" className="category-drag-handle" aria-label={`拖动${category.name}`} aria-describedby={instructionsId} aria-disabled={busy} title="拖动调整；方向键上下排序、左右调整层级" onPointerDown={(event) => startDrag(event, category.id)} onPointerMove={dragMove} onPointerUp={endDrag} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag} onKeyDown={(event) => keyboardMove(event, category)}><GripVertical size={17} /></button>
        <CategoryIcon icon={category.icon} size={17} />
        <div className="category-row-copy"><span title={path}>{category.name}</span><small>{dropTarget?.id === category.id ? dropTarget.position === "inside" ? "松开后移入此分类" : dropTarget.position === "before" ? "松开后排在此分类前" : "松开后排在此分类后" : `${data.sites.filter((site) => site.categoryId === category.id).length} 个站点`}</small></div>
        <div className="category-row-actions"><Button size="icon" variant="ghost" disabled={busy || draggingId !== null} aria-label={`编辑${category.name}`} onClick={() => editCategory(category)}><Pencil size={15} /></Button><Button size="icon" variant="ghost" className="category-delete-button" disabled={busy || draggingId !== null} aria-label={`删除${category.name}`} onClick={(event) => { deleteTriggerRef.current = event.currentTarget; setDeleting(category); setDeleteError(""); setDeleteOpen(true); }}><Trash2 size={15} /></Button></div>
      </div>)}
      {draggingId !== null && <div role="listitem" data-category-root className={cn("category-root-drop", dropTarget?.id === null && "drop-inside")}>拖到这里，移为顶级分类</div>}
    </div>
    <div className="category-scroll-hint">
      {hasMoreCategories && <button ref={scrollButtonRef} type="button" className="category-scroll-button" aria-label="向下滚动分类列表" aria-controls={listId} onClick={scrollCategoriesDown}>
        <ChevronDown size={16} aria-hidden="true" />
      </button>}
    </div>
    <span role="status" className="sr-only">{announcement}</span>
    {error && <p className="form-error" role="alert">{error}</p>}
    <form className="category-form" onSubmit={submit}>
      <button ref={editorToggleRef} type="button" className="category-editor-toggle" aria-label={`${editorExpanded ? "收起" : "展开"}${editing ? "修改分类" : "新建分类"}`} aria-expanded={editorExpanded} aria-controls={editorId} disabled={busy || draggingId !== null} onClick={() => setEditorExpanded((value) => !value)}>
        <span>{editing ? "修改分类" : "新建分类"}</span>
        {busy && <Loader2 size={14} className="spin" aria-label="正在保存" />}
        <ChevronDown size={17} className="category-editor-chevron" aria-hidden="true" />
      </button>
      <div id={editorId} className="category-editor-panel" data-state={editorExpanded ? "open" : "closed"} aria-hidden={!editorExpanded} inert={!editorExpanded}>
      <div className="category-editor-clip">
      <fieldset disabled={busy || draggingId !== null || !editorExpanded} className="category-editor-fields form-stack">
      <div className="category-editor-row">
        <label className="field">分类名称<Input ref={nameRef} placeholder="例如 设计灵感" maxLength={30} required value={name} onChange={(event) => setName(event.target.value)} /></label>
        <div className="field"><span>上级分类</span><SearchSelect label="上级分类" value={parentId} onValueChange={setParentId} disabled={busy || draggingId !== null} searchPlaceholder="搜索上级分类…" options={entries.filter(({ category }) => canReparentCategory(categories, editing, category.id)).map(({ category, path }) => ({ value: String(category.id), label: path, icon: <CategoryIcon icon={category.icon} size={15} /> }))} shortcuts={[{ value: "", label: "顶级分类", icon: <Folder size={15} /> }]} /></div>
        <label className="field category-weigh-field"><span>排序值</span><Input aria-label="排序值" type="number" step={1} min={-2147483648} max={2147483647} placeholder="自动" value={weigh} onChange={(event) => setWeigh(event.target.value)} /></label>
      </div>
      <fieldset className="category-icon-picker">
        <legend>分类图标<span>{categoryIcons.find((item) => item.id === icon)?.label}</span></legend>
        <div className="category-icon-options">{categoryIcons.map((item) => <label key={item.id} className="category-icon-option" title={item.label}>
          <input className="sr-only" type="radio" name={iconGroupId} value={item.id} aria-label={item.label} checked={icon === item.id} onChange={() => setIcon(item.id)} />
          <CategoryIcon icon={item.id} size={20} />
          {icon === item.id && <Check size={10} className="category-icon-check" aria-hidden="true" />}
        </label>)}</div>
      </fieldset>
      <div className="dialog-actions">{editing && <Button type="button" variant="ghost" onClick={resetForm}>取消编辑</Button>}<Button type="submit" disabled={busy || !name.trim()}>{busy ? <Loader2 size={15} className="spin" /> : editing ? <Check size={15} /> : <Plus size={15} />}{editing ? "保存分类" : "添加分类"}</Button></div>
      </fieldset></div></div>
    </form>
    </div>
  </DialogContent>
    <Dialog open={deleteOpen} onOpenChange={(value) => { if (!busy) setDeleteOpen(value); }}>
      <DialogContent role="alertdialog" className="category-delete-dialog" overlayClassName="category-delete-overlay" aria-busy={busy} onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }} onInteractOutside={(event) => { if (busy) event.preventDefault(); }} onCloseAutoFocus={(event) => {
        event.preventDefault();
        const trigger = deleteTriggerRef.current;
        (trigger?.isConnected ? trigger : listRef.current?.querySelector<HTMLButtonElement>("button") ?? editorToggleRef.current)?.focus();
      }}>
        <DialogHeader title="删除分类" icon={<Trash2 size={21} className="category-delete-icon" aria-hidden="true" />} description={`删除「${deleting?.name || ""}」后，直接关联的站点将移至「未分类」，子分类保留并提升一级。`} />
        {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
        <div className="dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => setDeleteOpen(false)}>取消</Button><Button type="button" variant="destructive" disabled={busy || !deleting} onClick={() => { if (deleting) void remove(deleting.id); }}>{busy && <Loader2 size={15} className="spin" aria-hidden="true" />}{busy ? "正在删除…" : "确认删除"}</Button></div>
      </DialogContent>
    </Dialog>
  </Dialog>;
}
