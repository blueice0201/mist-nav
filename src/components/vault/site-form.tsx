"use client";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type PointerEvent } from "react";
import { Plus, X, Link2, KeyRound, Loader2, Globe2, Folder, CircleMinus, GripVertical, Trash2, QrCode, LockKeyhole, Activity, SlidersHorizontal } from "lucide-react";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { Tooltip } from "@/components/ui/tooltip";
import { toast } from "sonner";
import type { CredentialInput, Site, SiteInput, VaultData } from "@/lib/types";
import { siteInput } from "@/lib/validation";
import { SITE_ACCESS_PASSWORD_MAX_LENGTH } from "@/lib/sites";
import { flattenCategories } from "@/lib/categories";
import { api, randomId } from "@/lib/utils";
import { CategoryIcon } from "./category-icon";
import { CredentialDialog } from "./credential-dialog";
import { collectSiteTags, SiteTagsField, type SiteTagsDraft } from "./site-tags-field";
import { TotpQrScanner } from "./totp-qr-scanner";

const SITE_FORM_TABS = [
  { value: "details", label: "基本信息", icon: Globe2 },
  { value: "account", label: "账号", icon: KeyRound },
  { value: "options", label: "选项", icon: SlidersHorizontal },
] as const;
type SiteFormTab = (typeof SITE_FORM_TABS)[number]["value"];

type LinkDrop = { id: string; after: boolean };
type LinkDrag = { id: string; pointerId: number; startX: number; startY: number; x: number; y: number; active: boolean; drop: LinkDrop | null };
type CredentialFields = { version: string; username: string; password: string; originalUsername: string; originalPassword: string; error: string };

export function SiteForm({ open, onOpenChange, site, data, defaultCategory, onSave, onSaveCredential, onDeleteCredential, onDelete }: { open: boolean; onOpenChange: (open: boolean) => void; site?: Site; data: VaultData; defaultCategory?: number; onSave: (values: SiteInput, id?: number) => Promise<void>; onSaveCredential: (values: CredentialInput, id?: number) => Promise<number>; onDeleteCredential: (id: number) => Promise<void>; onDelete: (id: number) => Promise<void> }) {
  const [name, setName] = useState(site?.name || ""); const [description, setDescription] = useState(site?.description || "");
  const [siteTags, setSiteTags] = useState<SiteTagsDraft>({ tags: site?.tags ?? [], draft: "" });
  const [tab, setTab] = useState<SiteFormTab>("details");
  const tabsId = useId();
  const editorRef = useRef<HTMLFormElement>(null);
  const previousHeight = useRef<string | null>(null);
  const tabRefs = useRef<Partial<Record<SiteFormTab, HTMLButtonElement>>>({});
  const nameRef = useRef<HTMLInputElement>(null);
  const weighRef = useRef<HTMLInputElement>(null);
  const archived = site?.archivedAt != null;
  const [isPublic, setIsPublic] = useState(site?.isPublic ?? false);
  const [monitor, setMonitor] = useState(site?.monitor ?? false);
  const publicHintId = useId();
  const monitorHintId = useId();
  const [accessEnabled, setAccessEnabled] = useState(site?.hasAccessPassword ?? false);
  const [accessPassword, setAccessPassword] = useState("");
  const accessHintId = useId();
  const [categoryId, setCategoryId] = useState(site?.categoryId ? String(site.categoryId) : defaultCategory ? String(defaultCategory) : "");
  const [credentialId, setCredentialId] = useState(site?.credentialId ? String(site.credentialId) : "none");
  const siteLoginVersion = !site ? "direct" : site.loginUsername || site.hasLoginPassword ? `site-${site.id}-${site.updatedAt}` : site.credentialId ? `legacy-${site.credentialId}` : "direct";
  const [credentialFields, setCredentialFields] = useState<CredentialFields>({ version: siteLoginVersion === "direct" ? "direct" : "pending", username: "", password: "", originalUsername: "", originalPassword: "", error: "" });
  const [credentialRetry, setCredentialRetry] = useState(0);
  const [credentialPick, setCredentialPick] = useState<{ id: number; token: number } | null>(null);
  const siteLoginRequest = useRef("");
  const credentialPickRequest = useRef("");
  const [links, setLinks] = useState(() => (site?.links || [""]).map((url) => ({ id: randomId(), url })));
  const [credentialDialog, setCredentialDialog] = useState<{ id?: number } | null>(null);
  const [totpSecret, setTotpSecret] = useState("");
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const totpFileInputRef = useRef<HTMLInputElement>(null);
  const [clearTotp, setClearTotp] = useState(false);
  const [error, setError] = useState<{ message: string; tab?: SiteFormTab } | null>(null); const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);
  const [weigh, setWeigh] = useState(String(site?.weigh ?? 0));
  const weighId = useId();
  const linkInstructionsId = useId();
  const detailsPanelRef = useRef<HTMLDivElement>(null);
  const linksRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<LinkDrag | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<LinkDrop | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const selectedCredential = data.credentials.find((item) => String(item.id) === credentialId);
  const pickedCredential = credentialPick ? data.credentials.find((item) => item.id === credentialPick.id) : undefined;
  const activeLoginVersion = credentialPick ? `pick-${credentialPick.id}-${credentialPick.token}-${credentialRetry}` : `${siteLoginVersion}-${credentialRetry}`;
  const credentialLoading = credentialFields.version !== activeLoginVersion;
  const credentialError = credentialLoading ? "" : credentialFields.error;
  const username = credentialLoading ? (credentialPick ? pickedCredential?.username || "" : site?.loginUsername || "") : credentialFields.username;
  const password = credentialLoading ? "" : credentialFields.password;
  useEffect(() => {
    if (!open) return;
    const version = `${siteLoginVersion}-${credentialRetry}`;
    if (siteLoginRequest.current === version) return;
    siteLoginRequest.current = version;
    const keepPick = (current: CredentialFields) => current.version === "loading" || current.version.startsWith("pick-");
    if (siteLoginVersion === "direct") {
      setCredentialFields((current) => keepPick(current) || current.version === version ? current : { version, username: "", password: "", originalUsername: "", originalPassword: "", error: "" });
      return;
    }
    const controller = new AbortController();
    const apply = (fields: CredentialFields) => {
      if (!controller.signal.aborted) setCredentialFields((current) => keepPick(current) ? current : fields);
    };
    const failed = (message: string) => apply({ version, username: site?.loginUsername || "", password: "", originalUsername: site?.loginUsername || "", originalPassword: "", error: message });
    const legacyUsername = site?.credentialId ? data.credentials.find((item) => item.id === site.credentialId)?.username || "" : "";
    if (site && (site.loginUsername || site.hasLoginPassword)) {
      api<{ username: string; password: string }>(`sites/${site.id}/login`, { method: "POST", signal: controller.signal }).then((value) => {
        apply({ version, username: value.username, password: value.password, originalUsername: value.username, originalPassword: value.password, error: "" });
      }).catch((err) => failed(err instanceof Error ? err.message : "登录信息加载失败"));
    } else if (site?.credentialId) {
      api<{ password: string }>(`credentials/${site.credentialId}/reveal`, { method: "POST", body: JSON.stringify({ kind: "password" }), signal: controller.signal }).then((value) => {
        apply({ version, username: legacyUsername, password: value.password, originalUsername: "", originalPassword: "", error: "" });
      }).catch((err) => failed(err instanceof Error ? err.message : "凭据加载失败"));
    }
    return () => {
      controller.abort();
      if (siteLoginRequest.current === version) siteLoginRequest.current = "";
    };
  }, [open, site, siteLoginVersion, credentialRetry]);
  useEffect(() => {
    if (!open || !credentialPick || !pickedCredential) return;
    const version = `pick-${credentialPick.id}-${credentialPick.token}-${credentialRetry}`;
    if (credentialPickRequest.current === version) return;
    credentialPickRequest.current = version;
    const controller = new AbortController();
    const username = pickedCredential.username;
    let settled = false;
    api<{ password: string }>(`credentials/${credentialPick.id}/reveal`, { method: "POST", body: JSON.stringify({ kind: "password" }), signal: controller.signal }).then((value) => {
      if (controller.signal.aborted) return;
      settled = true;
      setCredentialFields((current) => ({ ...current, version, username, password: value.password, error: "" }));
    }).catch((err) => {
      if (controller.signal.aborted) return;
      settled = true;
      setCredentialFields((current) => ({ ...current, version, username, password: "", error: err instanceof Error ? err.message : "凭据加载失败" }));
    });
    return () => {
      controller.abort();
      if (!settled && credentialPickRequest.current === version) credentialPickRequest.current = "";
    };
  }, [open, credentialPick, pickedCredential, credentialRetry]);
  function changeCredential(value: string) {
    if (value === credentialId) return;
    setCredentialId(value);
    if (value === "none") {
      setCredentialPick(null);
      setCredentialFields((current) => ({ ...current, version: `${siteLoginVersion}-${credentialRetry}`, error: "" }));
      return;
    }
    setCredentialPick({ id: Number(value), token: Date.now() });
    setCredentialFields((current) => ({ ...current, version: "loading", error: "" }));
  }
  const handleTotpDetected = useCallback((value: string) => {
    setTotpSecret(value);
    setClearTotp(false);
    toast.success("二维码解析成功，已填入验证器密钥");
  }, []);
  function openTotpScanner() {
    if (window.matchMedia("(max-width: 760px)").matches) setQrScannerOpen(true);
    else totpFileInputRef.current?.click();
  }
  async function decodeTotpImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const { BrowserQRCodeReader } = await import("@zxing/browser");
      const result = await new BrowserQRCodeReader().decodeFromImageUrl(url);
      const value = result.getText().trim();
      if (!value) throw new Error("empty-qr");
      handleTotpDetected(value);
    } catch {
      toast.error("无法识别图片中的二维码，请选择清晰、完整的二维码图片。");
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  useLayoutEffect(() => {
    const from = previousHeight.current;
    previousHeight.current = null;
    if (!from || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const dialog = editorRef.current?.closest(".site-form-tabbed-dialog");
    if (!dialog) return;
    // Animate between the two rendered heights, then return control to the natural layout.
    const styles = getComputedStyle(dialog);
    const to = styles.height;
    if (from === to) return;
    const animation = dialog.animate([{ height: from }, { height: to }], {
      duration: 240,
      easing: styles.getPropertyValue("--motion-ease").trim(),
    });
    const restoreScrollbars = () => dialog.classList.remove("site-form-resizing");
    dialog.classList.add("site-form-resizing");
    animation.onfinish = restoreScrollbars;
    return () => {
      animation.onfinish = null;
      animation.cancel();
      restoreScrollbars();
    };
  }, [tab]);
  function selectTab(value: SiteFormTab, focus = false) {
    if (tab !== value) {
      if (dragRef.current) cancelDrag();
      const dialog = editorRef.current?.closest(".site-form-tabbed-dialog");
      previousHeight.current = dialog ? getComputedStyle(dialog).height : null;
      setTab(value);
    }
    if (focus) tabRefs.current[value]?.focus();
  }
  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    const index = SITE_FORM_TABS.findIndex((item) => item.value === tab);
    const nextIndex = event.key === "Home" ? 0
      : event.key === "End" ? SITE_FORM_TABS.length - 1
        : event.key === "ArrowLeft" ? (index + SITE_FORM_TABS.length - 1) % SITE_FORM_TABS.length
          : event.key === "ArrowRight" ? (index + 1) % SITE_FORM_TABS.length : null;
    if (nextIndex === null) return;
    event.preventDefault();
    selectTab(SITE_FORM_TABS[nextIndex].value, true);
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (busy || deleteOpen || credentialLoading || credentialError) return; setError(null);
    // Validate every tab together; native validation cannot focus a hidden input.
    if (weighRef.current?.validity.badInput) {
      setError({ message: "排序值必须为整数", tab: "options" });
      selectTab("options", tab !== "options");
      return;
    }
    const nextCredentialId = credentialId === "none" ? null : Number(credentialId);
    const loginChanged = nextCredentialId !== (site?.credentialId ?? null) || username !== credentialFields.originalUsername || password !== credentialFields.originalPassword;
    const credential = loginChanged ? { username, password: password !== credentialFields.originalPassword ? password : undefined } : undefined;
    const nextAccessPassword = !accessEnabled ? (site?.hasAccessPassword ? null : undefined) : accessPassword ? accessPassword : site?.hasAccessPassword ? undefined : "";
    if (nextAccessPassword === "") {
      setError({ message: "请设置访问密码", tab: "options" });
      if (tab !== "options") selectTab("options", true);
      return;
    }
    const parsed = siteInput.safeParse({ name, description, tags: collectSiteTags(siteTags), isPublic, monitor, weigh: weigh.trim() ? Number(weigh) : undefined, categoryId: categoryId ? Number(categoryId) : null, credentialId: credentialId === "none" ? null : Number(credentialId), credential, links: links.map(({ url }) => /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`), pinned: site?.pinned ?? false, totpSecret: clearTotp ? "" : totpSecret || undefined, ...(nextAccessPassword !== undefined ? { accessPassword: nextAccessPassword } : {}) });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue.path[0];
      const invalidTab = field === "credentialId" || field === "credential" || field === "totpSecret" ? "account" : field === "isPublic" || field === "monitor" || field === "weigh" || field === "accessPassword" ? "options" : "details";
      setError({ message: issue.message, tab: invalidTab });
      if (tab !== invalidTab) selectTab(invalidTab, true);
      else if (field === "name") nameRef.current?.focus();
      return;
    }
    setBusy(true);
    try { await onSave(parsed.data, site?.id); onOpenChange(false); }
    catch (err) { setError({ message: err instanceof Error ? err.message : "保存失败，请重试" }); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!site || busy || !deleteOpen) return;
    setBusy(true); setDeleting(true); setDeleteError("");
    try { await onDelete(site.id); setDeleteOpen(false); onOpenChange(false); }
    catch (err) { setDeleteError(err instanceof Error ? err.message : "删除失败，请重试"); }
    finally { setBusy(false); setDeleting(false); }
  }
  function updateLink(index: number, url: string) { setLinks((previous) => previous.map((link, i) => i === index ? { ...link, url } : link)); }
  function moveLink(id: string, drop: LinkDrop) {
    const from = links.findIndex((link) => link.id === id);
    const target = links.findIndex((link) => link.id === drop.id);
    if (busy || from < 0 || target < 0 || from === target) return;
    const next = [...links];
    const [moved] = next.splice(from, 1);
    const to = next.findIndex((link) => link.id === drop.id) + Number(drop.after);
    next.splice(to, 0, moved);
    setLinks(next);
    setAnnouncement(`原网址 ${from + 1} 已移至网址 ${to + 1}，保存后生效。`);
  }
  function cancelDrag() { dragRef.current = null; setDraggingId(null); setDropTarget(null); }
  const updateDrop = useCallback((x: number, y: number) => {
    const drag = dragRef.current; const list = linksRef.current;
    if (!drag || !list) return;
    const element = document.elementFromPoint(x, y);
    let next: LinkDrop | null = null;
    if (element && list.contains(element)) {
      const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-link-id]"));
      const row = rows.find((item) => y < item.getBoundingClientRect().bottom + 4) ?? rows.at(-1);
      if (row && row.dataset.linkId !== drag.id) {
        const box = row.getBoundingClientRect();
        next = { id: row.dataset.linkId!, after: y >= box.top + box.height / 2 };
      }
    }
    drag.drop = next;
    setDropTarget((previous) => previous?.id === next?.id && previous?.after === next?.after ? previous : next);
  }, []);
  useEffect(() => {
    if (draggingId === null) return;
    let frame: number;
    function scroll() {
      const drag = dragRef.current;
      const panel = detailsPanelRef.current;
      if (drag && panel) {
        const box = panel.getBoundingClientRect(); const before = panel.scrollTop;
        if (drag.x >= box.left && drag.x <= box.right && drag.y >= box.top && drag.y <= box.bottom) {
          if (drag.y < box.top + 45) panel.scrollTop -= 7;
          else if (drag.y > box.bottom - 45) panel.scrollTop += 7;
          if (before !== panel.scrollTop) updateDrop(drag.x, drag.y);
        }
      }
      frame = requestAnimationFrame(scroll);
    }
    frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [draggingId, updateDrop]);
  function startDrag(event: PointerEvent<HTMLButtonElement>, id: string) {
    if (busy || links.length < 2 || event.button !== 0 || !event.isPrimary) return;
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
    if (drag.active) updateDrop(event.clientX, event.clientY);
    cancelDrag();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (drag.active && drag.drop) moveLink(drag.id, drag.drop);
  }
  function keyboardMove(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    if (dragRef.current) return;
    const target = index + (event.key === "ArrowUp" ? -1 : 1);
    if (links[target]) moveLink(links[index].id, { id: links[target].id, after: target > index });
  }
  return <Dialog open={open} onOpenChange={(value) => !busy && onOpenChange(value)}>
    <DialogContent className="site-form-dialog site-form-tabbed-dialog" onOpenAutoFocus={(event) => {
      if (tab === "details" && nameRef.current) { event.preventDefault(); nameRef.current.focus(); }
    }} onEscapeKeyDown={(event) => { if (dragRef.current) { event.preventDefault(); cancelDrag(); } }}>
      <DialogHeader title={site ? "编辑站点" : "添加一个新站点"} description="多个网址可以放在一起，共用一份账号与验证器。" />
      <form ref={editorRef} onSubmit={submit} onChange={() => { if (error?.tab === tab) setError(null); }} noValidate className="form-stack site-form-editor">
        <div className="site-form-tabs" role="tablist" aria-label="站点设置" onKeyDown={navigateTabs}>
          {SITE_FORM_TABS.map(({ value, label, icon: Icon }) => <button key={value} type="button" role="tab"
            ref={(node) => { tabRefs.current[value] = node ?? undefined; }} id={`${tabsId}-tab-${value}`}
            aria-selected={tab === value} aria-controls={`${tabsId}-panel-${value}`} tabIndex={tab === value ? 0 : -1}
            onClick={() => selectTab(value)}><Icon size={15} aria-hidden="true" />{label}</button>)}
        </div>
        <div ref={detailsPanelRef} className="site-form-panel" id={`${tabsId}-panel-details`} role="tabpanel" aria-labelledby={`${tabsId}-tab-details`} hidden={tab !== "details"}>
          <div className="form-stack">
            <div className="form-row"><label className="field">站点名称<Input ref={nameRef} placeholder="例如 Figma" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} required /></label><div className="field"><span>分类</span><SearchSelect label="分类" value={categoryId} onValueChange={setCategoryId} disabled={busy} searchPlaceholder="搜索分类…" groupLabel="我的分类" options={flattenCategories(data.categories).map(({ category, path }) => ({ value: String(category.id), label: path, icon: <CategoryIcon icon={category.icon} size={16} /> }))} shortcuts={[{ value: "", label: "未分类", icon: <Folder size={16} /> }]} /></div></div>
            <label className="field">一句备注 <span className="optional">可选</span><Input placeholder="这个站点用来做什么？" value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} /></label>
            <SiteTagsField value={siteTags} onChange={setSiteTags} disabled={busy} />
            <fieldset className="form-section"><legend><Link2 size={15} />网址入口 <span>{links.length}</span></legend>
              <div className="url-inputs" ref={linksRef}>{links.map((link, index) => <div key={link.id} data-link-id={link.id} className={`url-row${draggingId === link.id ? " is-dragging" : ""}${dropTarget?.id === link.id ? dropTarget.after ? " drop-after" : " drop-before" : ""}`}>
                <button type="button" className="url-drag-handle" aria-label={`拖动网址 ${index + 1} 调整位置`} aria-describedby={linkInstructionsId} disabled={busy || links.length === 1} onPointerDown={(event) => startDrag(event, link.id)} onPointerMove={dragMove} onPointerUp={endDrag} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag} onKeyDown={(event) => keyboardMove(event, index)}><GripVertical size={17} /></button>
                <label className="url-entry"><span className="url-entry-label">网址 {index + 1}{index === 0 && links.length > 1 && <span>（默认）</span>}</span><span className="input-with-icon"><Globe2 size={15} /><Input placeholder="https://example.com" value={link.url} maxLength={2048} required disabled={busy} onChange={(e) => updateLink(index, e.target.value)} /></span></label>
                <Button type="button" variant="ghost" size="icon" className="url-remove-button" aria-label={`移除网址 ${index + 1}`} disabled={busy || links.length === 1 || draggingId !== null} onClick={() => setLinks((previous) => previous.length > 1 ? previous.filter((item) => item.id !== link.id) : previous)}><X size={16} strokeWidth={3} /></Button>
              </div>)}</div>
              <span id={linkInstructionsId} className="sr-only">支持鼠标和触屏拖动，也可聚焦手柄后用上下方向键调整顺序，Escape 取消拖动。保存站点后生效。</span>
              <span role="status" className="sr-only">{announcement}</span>
              {links.length < 20 && <Button type="button" variant="ghost" size="sm" className="add-link-button" disabled={busy || draggingId !== null} onClick={() => setLinks([...links, { id: randomId(), url: "" }])}><Plus size={15} />添加网址入口</Button>}
            </fieldset>
          </div>
        </div>
        <div className="site-form-panel" id={`${tabsId}-panel-options`} role="tabpanel" aria-labelledby={`${tabsId}-tab-options`} hidden={tab !== "options"}>
          <div className="form-stack">
            <div className="settings-options">
              <button type="button" role="switch" aria-label="公开站点" aria-describedby={publicHintId} aria-checked={isPublic} disabled={busy || archived} onClick={() => setIsPublic((value) => !value)}><span><Globe2 size={18} /><span className="setting-label"><strong>公开站点</strong><small id={publicHintId}>{archived ? "站点已归档，取消归档后可重新公开。" : "允许未登录访客查看名称、备注、标签和网址；账号、密码与验证器仅自己可见。"}</small></span></span><span>{isPublic ? "公开" : "私有"}<span className="appearance-switch" aria-hidden="true"><span /></span></span></button>
              <button type="button" role="switch" aria-label="是否检测" aria-describedby={monitorHintId} aria-checked={monitor} disabled={busy} onClick={() => setMonitor((value) => !value)}><span><Activity size={18} /><span className="setting-label"><strong>是否检测</strong><small id={monitorHintId}>{archived ? "归档期间不检测。取消归档后，已开启的站点按 3 天一次继续检测。" : "开启后，定时任务检查全部网址入口。检测完成后，3 天内不再重复检测。"}</small></span></span><span>{monitor ? "已开启" : "未开启"}<span className="appearance-switch" aria-hidden="true"><span /></span></span></button>
              <button type="button" role="switch" aria-label="访问密码" aria-describedby={accessHintId} aria-checked={accessEnabled} disabled={busy} onClick={() => { setAccessEnabled((value) => !value); setError(null); }}><span><LockKeyhole size={18} /><span className="setting-label"><strong>访问密码</strong><small id={accessHintId}>站点仍正常显示。打开网址前需要先验证；公开后，未登录访客也要输入。</small></span></span><span>{accessEnabled ? "已开启" : "未开启"}<span className="appearance-switch" aria-hidden="true"><span /></span></span></button>
            </div>
            {accessEnabled && <label className="field">访问密码{site?.hasAccessPassword && <span className="optional">留空则保留</span>}
              <Input type="password" autoComplete="new-password" maxLength={SITE_ACCESS_PASSWORD_MAX_LENGTH} value={accessPassword} disabled={busy} placeholder={site?.hasAccessPassword ? "留空则保留当前访问密码" : "打开网址前需要输入的密码"} onChange={(event) => setAccessPassword(event.target.value)} />
            </label>}
            <div className="field"><label htmlFor={weighId}>排序值</label><Input ref={weighRef} id={weighId} type="number" step={1} min={-2147483648} max={2147483647} value={weigh} onChange={(event) => setWeigh(event.target.value)} /></div>
          </div>
        </div>
        <div className="site-form-panel" id={`${tabsId}-panel-account`} role="tabpanel" aria-labelledby={`${tabsId}-tab-account`} hidden={tab !== "account"}>
          <SearchSelect label="选择凭据" value={credentialId} onValueChange={changeCredential} disabled={busy} searchPlaceholder="搜索凭据名称或账号…" groupLabel="已保存的凭据" options={data.credentials.map((credential) => ({ value: String(credential.id), label: credential.title, description: credential.username || "未填账号", icon: <KeyRound size={16} /> }))} shortcuts={[{ value: "none", label: "不使用已有凭据", icon: <CircleMinus size={16} /> }]} />
          <div className="site-form-credential-help">
            <p className="field-help" aria-hidden={!!selectedCredential}>账号和密码只保存在这个站点，不会创建或修改登录凭据。</p>
            <p className="field-help" aria-hidden={!selectedCredential}>选择后会把凭据的账号和密码复制到这个站点。之后的修改只更新站点，不会改动凭据。</p>
          </div>
          <Button type="button" variant="ghost" size="sm" className="site-form-credential-edit" aria-hidden={!selectedCredential} disabled={busy || !selectedCredential} onClick={() => { if (selectedCredential) setCredentialDialog({ id: selectedCredential.id }); }}><KeyRound size={14} />查看或编辑凭据</Button>
          <div className="credential-fields">
            <div className="form-row">
              <label className="field">登录账号<Input autoComplete="off" placeholder="邮箱或用户名" maxLength={320} value={username} disabled={busy || credentialLoading || !!credentialError} onChange={(event) => setCredentialFields((previous) => ({ ...previous, username: event.target.value }))} /></label>
              <label className="field">密码<Input type="password" autoComplete="new-password" placeholder="网站的登录密码" maxLength={4096} value={password} disabled={busy || credentialLoading || !!credentialError} onChange={(event) => setCredentialFields((previous) => ({ ...previous, password: event.target.value }))} /></label>
            </div>
            <label className="field">{site?.hasTotp ? "更换站点验证器密钥" : "站点验证器密钥"}<span className="optional">可选</span><span className="totp-secret-field"><Input autoComplete="off" placeholder={site?.hasTotp ? "留空保留原密钥" : "Base32 密钥或 otpauth:// 链接"} value={totpSecret} maxLength={2048} disabled={busy || clearTotp} onChange={(e) => setTotpSecret(e.target.value)} type="password" /><Button type="button" variant="ghost" size="icon" className="totp-scan-button" aria-label="扫描或上传验证器二维码" disabled={busy || clearTotp} onClick={openTotpScanner}><QrCode size={18} aria-hidden="true" /></Button></span></label>
            <input ref={totpFileInputRef} className="totp-file-input" type="file" accept="image/*" aria-label="上传验证器二维码图片" onChange={decodeTotpImage} />
            {site?.hasTotp && <label className="checkbox-field"><input type="checkbox" checked={clearTotp} disabled={busy} onChange={(event) => setClearTotp(event.target.checked)} />移除本站点已保存的验证器</label>}
          </div>
        </div>
        <div className="site-form-footer">
          <span className="sr-only" role="status">{credentialLoading ? "正在加载账号密码…" : ""}</span>
          {credentialError && <div className="form-error" role="alert">{credentialError}<Button type="button" variant="ghost" size="sm" onClick={() => setCredentialRetry((value) => value + 1)}>重新加载</Button></div>}
          {error && (!error.tab || error.tab === tab) && <p className="form-error" role="alert">{error.message}</p>}
          <div className="dialog-actions">
            {site && <Tooltip content="删除站点"><Button ref={deleteTriggerRef} type="button" variant="ghost" size="icon" className="site-form-delete" aria-label={deleting ? "正在删除站点" : "删除站点"} disabled={busy} onClick={() => { setDeleteError(""); setDeleteOpen(true); }}>{deleting ? <Loader2 size={18} className="spin" /> : <Trash2 size={18} />}</Button></Tooltip>}
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>取消</Button>
            <Button type="submit" disabled={busy || credentialLoading || !!credentialError} aria-busy={credentialLoading || busy}>
              {(busy || credentialLoading) && <Loader2 size={15} className="spin" aria-hidden="true" />}
              {deleting ? "正在删除…" : busy ? "正在保存…" : site ? "保存修改" : "添加站点"}
            </Button>
          </div>
        </div>
      </form>
    </DialogContent>
    {site && <Dialog open={deleteOpen} onOpenChange={(value) => { if (!busy) setDeleteOpen(value); }}>
      <DialogContent role="alertdialog" className="site-delete-dialog" overlayClassName="site-delete-overlay" aria-busy={deleting}
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
        onInteractOutside={(event) => { if (busy) event.preventDefault(); }}
        onCloseAutoFocus={(event) => { if (deleteTriggerRef.current?.isConnected) { event.preventDefault(); deleteTriggerRef.current.focus(); } }}>
        <DialogHeader title="删除站点" icon={<Trash2 size={21} className="site-delete-icon" aria-hidden="true" />} description={`确认删除站点「${site.name}」？此操作无法撤销，关联凭据会保留。`} />
        {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
        <div className="dialog-actions">
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setDeleteOpen(false)}>取消</Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={remove}>{deleting && <Loader2 size={15} className="spin" aria-hidden="true" />}{deleting ? "正在删除…" : "确认删除"}</Button>
        </div>
      </DialogContent>
    </Dialog>}
    {credentialDialog && <CredentialDialog open onOpenChange={(value) => { if (!value) setCredentialDialog(null); }} data={data} initialCredentialId={credentialDialog.id} defaultEditorExpanded={!credentialDialog.id} defaultTitle={`${name.trim() || "新站点"}账号`} onSave={onSaveCredential} onDelete={async (id) => {
      await onDeleteCredential(id);
      if (String(id) === credentialId) changeCredential("none");
    }} onCreated={(id) => { changeCredential(String(id)); setCredentialDialog(null); }} />}
    <TotpQrScanner open={qrScannerOpen} onOpenChange={setQrScannerOpen} onDetected={handleTotpDetected} />
  </Dialog>;
}

