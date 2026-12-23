"use client";
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Eye, KeyRound, Loader2, Pencil, Search, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { CredentialInput, VaultData } from "@/lib/types";
import { CredentialEditor } from "./credential-form";
import { SecretPanel } from "./secret-panel";

type CredentialSettingsProps = {
  data: VaultData; initialCredentialId?: number;
  defaultEditorExpanded?: boolean; defaultTitle?: string; autoFocus?: boolean;
  onSave: (value: CredentialInput, id?: number) => Promise<number>; onCreated?: (id: number) => void;
  onDelete: (id: number) => Promise<void>; onSelect?: (id: number) => Promise<void>;
};
export type CredentialSettingsHandle = { close: () => void };
const CREDENTIAL_PAGE_SIZE = 5;

export function CredentialDialog({ open, onOpenChange, ...props }: CredentialSettingsProps & {
  open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const settingsRef = useRef<CredentialSettingsHandle>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  return <Dialog open={open} onOpenChange={(value) => { if (value) onOpenChange(true); else settingsRef.current?.close(); }}>
    <DialogContent className="category-dialog credential-dialog" onOpenAutoFocus={() => { returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }} onCloseAutoFocus={(event) => {
      const trigger = returnFocus.current;
      if (!trigger?.isConnected) return;
      // Deleting the site's selected credential disables the trigger in the account tab.
      const target = trigger.matches(":disabled") ? trigger.closest('[role="tabpanel"]')?.querySelector<HTMLElement>("button:not(:disabled)") : trigger;
      if (target) { event.preventDefault(); target.focus(); }
    }}>
      <CredentialSettings ref={settingsRef} {...props} onClose={() => onOpenChange(false)} />
    </DialogContent>
  </Dialog>;
}

export function CredentialSettings({ ref, data, initialCredentialId, defaultEditorExpanded = false, defaultTitle, autoFocus = false, onSave, onCreated, onDelete, onSelect, onClose }: CredentialSettingsProps & {
  ref?: Ref<CredentialSettingsHandle>; onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState(initialCredentialId);
  const [editor, setEditor] = useState<{ id?: number } | null>(defaultEditorExpanded ? {} : null);
  const [editorExpanded, setEditorExpanded] = useState(defaultEditorExpanded);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(() => Math.floor(Math.max(0, data.credentials.findIndex((item) => item.id === initialCredentialId)) / CREDENTIAL_PAGE_SIZE) + 1);
  const [busy, setBusy] = useState(false);
  const [selectionError, setSelectionError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; title: string; usageCount: number }>();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [editorVersion, setEditorVersion] = useState(0);
  const settings = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);
  const previousPageHeight = useRef<string | null>(null);
  const editorToggle = useRef<HTMLButtonElement>(null);
  const editorPanel = useRef<HTMLDivElement>(null);
  const editorId = useId();
  const selected = data.credentials.find((item) => item.id === selectedId);
  const editing = editorExpanded ? data.credentials.find((item) => item.id === editor?.id) : undefined;
  const query = search.trim().toLocaleLowerCase();
  const credentials = data.credentials.filter((item) => `${item.title} ${item.username}`.toLocaleLowerCase().includes(query));
  const totalPages = Math.max(1, Math.ceil(credentials.length / CREDENTIAL_PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const visibleCredentials = credentials.slice((currentPage - 1) * CREDENTIAL_PAGE_SIZE, currentPage * CREDENTIAL_PAGE_SIZE);
  const pageNumbers = totalPages <= 7 ? Array.from({ length: totalPages }, (_, index) => index + 1)
    : [...new Set([1, 2, currentPage, totalPages - 1, totalPages])].sort((a, b) => a - b);
  const pageItems: (number | string)[] = [];
  pageNumbers.forEach((number, index) => {
    const previous = pageNumbers[index - 1];
    if (previous !== undefined && number - previous === 2) pageItems.push(previous + 1);
    else if (previous !== undefined && number - previous > 2) pageItems.push(`gap-${number}`);
    pageItems.push(number);
  });
  const relatedSites = data.sites.filter((site) => site.credentialId === selectedId);

  useImperativeHandle(ref, () => ({ close: () => { if (!busy) onClose(); } }));

  useLayoutEffect(() => {
    const from = previousPageHeight.current;
    previousPageHeight.current = null;
    const dialog = settings.current?.closest(".credential-dialog");
    if (!from || !dialog || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const styles = getComputedStyle(dialog);
    const to = styles.height;
    if (from === to) return;

    dialog.classList.add("credential-dialog-resizing");
    const animation = dialog.animate([{ height: from }, { height: to }], {
      duration: 240,
      easing: styles.getPropertyValue("--motion-ease").trim(),
    });
    const restoreOverflow = () => dialog.classList.remove("credential-dialog-resizing");
    animation.onfinish = animation.oncancel = restoreOverflow;
    return () => {
      animation.onfinish = animation.oncancel = null;
      animation.cancel();
      restoreOverflow();
    };
  }, [currentPage]);

  useEffect(() => {
    if (!editorExpanded) return;
    const frame = requestAnimationFrame(() => editorPanel.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [editorExpanded, editorVersion]);

  function showEditor(id?: number) { setEditor({ id }); setEditorExpanded(true); setEditorVersion((value) => value + 1); }
  function closeEditor() { setEditorExpanded(false); requestAnimationFrame(() => editorToggle.current?.focus({ preventScroll: true })); }
  function changePage(value: number) {
    if (value !== currentPage) {
      const dialog = settings.current?.closest(".credential-dialog");
      // Sample the current rendered height so reversing mid-transition won't jump.
      previousPageHeight.current = dialog ? getComputedStyle(dialog).height : null;
    }
    setPage(value);
    setSelectedId(undefined);
  }
  async function save(value: CredentialInput, id?: number) {
    const savedId = await onSave(value, id);
    const savedIndex = data.credentials.findIndex((item) => item.id === savedId);
    setPage(Math.floor((savedIndex === -1 ? data.credentials.length : savedIndex) / CREDENTIAL_PAGE_SIZE) + 1);
    setSelectedId(savedId); setSearch(""); closeEditor();
    if (id === undefined) onCreated?.(savedId);
  }
  async function select(id: number) {
    if (!onSelect || busy) return;
    setBusy(true); setSelectionError("");
    try { await onSelect(id); }
    catch (error) { setSelectionError(error instanceof Error ? error.message : "关联失败，请重试"); }
    finally { setBusy(false); }
  }

  async function remove(id: number) {
    if (busy) return;
    setBusy(true); setDeleteError("");
    try {
      await onDelete(id);
      if (selectedId === id) { setSelectedId(undefined); setSelectionError(""); }
      if (editor?.id === id) { setEditorExpanded(false); setEditor(null); }
      setDeleteOpen(false);
    } catch (error) { setDeleteError(error instanceof Error ? error.message : "删除凭据失败，请重试"); }
    finally { setBusy(false); }
  }

  return <div ref={settings} className="credential-settings" aria-busy={busy}>
      <DialogHeader title="账号凭据" description="集中保存账号凭据。选择后会复制到站点，之后站点与凭据各自独立。" />
      <div className="credential-settings-body">
      <div className="credential-search"><Search size={16} aria-hidden="true" /><Input ref={searchInput} autoFocus={autoFocus} aria-label="搜索凭据" placeholder="搜索凭据名称或账号…" value={search} disabled={busy} onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></div>
      <div className="category-list credential-manage-list" role="list" aria-label="已保存的凭据">
        {!credentials.length && <p className="field-help">{query ? "没有找到匹配的凭据，试试其他名称或账号。" : "还没有凭据，在下方新建第一份。"}</p>}
        {visibleCredentials.map((credential) => <div className={cn("credential-manage-row", selectedId === credential.id && "is-selected")} role="listitem" key={credential.id}>
          <button type="button" className="credential-view-button" aria-label={`查看${credential.title}`} aria-pressed={selectedId === credential.id} disabled={busy} onClick={() => { setSelectedId(credential.id); setEditorExpanded(false); }}>
            <KeyRound size={17} className="credential-view-key" aria-hidden="true" />
            <span className="credential-view-label"><strong title={credential.title}>{credential.title}</strong><small title={credential.username}>{credential.username || "未填写账号"}</small></span>
            <small className="credential-view-usage">{data.sites.filter((site) => site.credentialId === credential.id).length} 个站点</small>
            <span className="credential-view-icon"><Eye size={15} aria-hidden="true" /></span>
          </button>
          <Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={`编辑${credential.title}`} onClick={() => { setSelectedId(credential.id); showEditor(credential.id); }}><Pencil size={15} aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="icon" className="credential-delete-button" disabled={busy} aria-label={`删除${credential.title}`} onClick={(event) => {
            deleteTriggerRef.current = event.currentTarget;
            setDeleteTarget({ id: credential.id, title: credential.title, usageCount: data.sites.filter((site) => site.credentialId === credential.id).length });
            setDeleteError(""); setDeleteOpen(true);
          }}><Trash2 size={15} aria-hidden="true" /></Button>
        </div>)}
      </div>
      {totalPages > 1 && <nav className="credential-pagination" aria-label="凭据分页">
        <button type="button" aria-label="上一页" disabled={busy || currentPage === 1} onClick={() => changePage(currentPage - 1)}><ChevronLeft size={16} aria-hidden="true" /></button>
        {pageItems.map((item) => typeof item === "number" ? <button type="button" key={item} aria-label={`第 ${item} 页`} aria-current={currentPage === item ? "page" : undefined} disabled={busy} onClick={() => changePage(item)}>{item}</button> : <span key={item} aria-hidden="true">…</span>)}
        <button type="button" aria-label="下一页" disabled={busy || currentPage === totalPages} onClick={() => changePage(currentPage + 1)}><ChevronRight size={16} aria-hidden="true" /></button>
      </nav>}
      {selected && !editorExpanded && <section className="credential-preview" aria-label={`${selected.title}详情`}>
        <div className="credential-preview-heading"><h3>{selected.title}</h3><Button type="button" variant="ghost" size="sm" onClick={() => showEditor(selected.id)}><Pencil size={13} />编辑</Button></div>
        <SecretPanel key={`${selected.id}-${selected.updatedAt}`} credential={selected} />
        {!selected.hasPassword && <p className="field-help">尚未保存密码。</p>}
        <p className="field-help credential-usage">{relatedSites.length ? `曾被 ${relatedSites.length} 个站点选择：${relatedSites.map((site) => site.name).join("、")}。修改凭据不会改这些站点已保存的账号密码。` : "还没有站点选择过这份凭据。添加或编辑站点时可以选择它，账号密码会复制到站点。"}</p>
        {onSelect && <div className="dialog-actions"><Button type="button" disabled={busy} onClick={() => void select(selected.id)}>{busy ? "正在复制…" : "复制到本站点"}</Button></div>}
      </section>}
      {selectionError && <p className="form-error" role="alert">{selectionError}</p>}
      <div className="category-form">
        <button ref={editorToggle} type="button" className="category-editor-toggle" aria-expanded={editorExpanded} aria-controls={editorId} disabled={busy} onClick={() => editorExpanded ? closeEditor() : showEditor()}>
          <span>{editing ? "编辑凭据" : "新建凭据"}</span><ChevronDown size={17} className="category-editor-chevron" aria-hidden="true" />
        </button>
        <div ref={editorPanel} id={editorId} className="category-editor-panel" data-state={editorExpanded ? "open" : "closed"} aria-hidden={!editorExpanded} inert={!editorExpanded}>
          <div className="category-editor-clip">
            {editor && <div className="credential-editor"><CredentialEditor key={`${editor.id ?? "new"}-${editorVersion}`} credential={data.credentials.find((item) => item.id === editor.id)} defaultTitle={defaultTitle} usageCount={data.sites.filter((site) => site.credentialId === editor.id).length} onSave={save} onCancel={closeEditor} onBusyChange={setBusy} /></div>}
          </div>
        </div>
      </div>
      </div>
      <Dialog open={deleteOpen} onOpenChange={(value) => { if (!busy) setDeleteOpen(value); }}>
        <DialogContent role="alertdialog" className="credential-delete-dialog" overlayClassName="credential-delete-overlay" aria-busy={busy}
          onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
          onInteractOutside={(event) => { if (busy) event.preventDefault(); }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = deleteTriggerRef.current;
            (trigger?.isConnected && !trigger.disabled ? trigger : searchInput.current)?.focus();
          }}>
          <DialogHeader title="删除凭据" icon={<Trash2 size={21} className="credential-delete-icon" aria-hidden="true" />}
            description={`确认删除「${deleteTarget?.title ?? ""}」？${deleteTarget?.usageCount ? `这份凭据将从 ${deleteTarget.usageCount} 个站点解绑，站点上已保存的账号密码会保留。` : ""}此操作无法撤销。`} />
          {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
          <div className="dialog-actions">
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setDeleteOpen(false)}>取消</Button>
            <Button type="button" variant="destructive" disabled={busy || !deleteTarget} onClick={() => { if (deleteTarget) void remove(deleteTarget.id); }}>{busy && <Loader2 size={15} className="spin" aria-hidden="true" />}{busy ? "正在删除…" : "确认删除"}</Button>
          </div>
        </DialogContent>
      </Dialog>
  </div>;
}
