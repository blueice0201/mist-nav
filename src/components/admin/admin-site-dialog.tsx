"use client";

import { collectSiteTags, SiteTagsField, type SiteTagsDraft } from "@/components/vault/site-tags-field";
import { useEffect, useId, useState } from "react";
import { Activity, Archive, Folder, Globe2, Link2, Loader2, LockKeyhole, Plus, X } from "lucide-react";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { CategoryIcon } from "@/components/vault/category-icon";
import { adminSiteInput, type AdminSite, type AdminSiteDetail, type AdminSiteInput } from "@/lib/admin";
import { SITE_ACCESS_PASSWORD_MAX_LENGTH } from "@/lib/sites";
import { flattenCategories } from "@/lib/categories";
import { api } from "@/lib/utils";

export function AdminSiteDialog({ site, onClose, onSaved }: { site: AdminSite; onClose: () => void; onSaved: (name: string) => Promise<void> }) {
  const [detail, setDetail] = useState<AdminSiteDetail | null>(null);
  const [error, setError] = useState(""); const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api<AdminSiteDetail>(`admin/sites/${site.id}`, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setDetail(result);
    }).catch((err) => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "站点信息加载失败"); });
    return () => controller.abort();
  }, [site.id, retry]);
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}><DialogContent className="site-form-dialog admin-site-dialog dialog-fixed-header">
    <DialogHeader title="编辑站点" description={`所属用户：${detail?.site.ownerUsername ?? site.ownerUsername}`} />
    <div className="dialog-scroll-body">
    {detail ? <AdminSiteEditor detail={detail} busy={busy} setBusy={setBusy} onClose={onClose} onSaved={onSaved} /> : error ? <div className="form-stack"><p className="form-error" role="alert">{error}</p><Button variant="secondary" onClick={() => { setError(""); setRetry((value) => value + 1); }}>重新加载</Button></div> : <p className="field-help" role="status"><Loader2 size={16} className="spin" />正在加载站点信息…</p>}
    </div>
  </DialogContent></Dialog>;
}

function AdminSiteEditor({ detail: { site, categories }, busy, setBusy, onClose, onSaved }: { detail: AdminSiteDetail; busy: boolean; setBusy: (value: boolean) => void; onClose: () => void; onSaved: (name: string) => Promise<void> }) {
  const [value, setValue] = useState<AdminSiteInput>({ name: site.name, description: site.description, categoryId: site.categoryId, links: site.links, pinned: site.pinned, isPublic: site.isPublic, monitor: site.monitor, weigh: site.weigh });
  const [siteTags, setSiteTags] = useState<SiteTagsDraft>({ tags: site.tags, draft: "" });
  const wasArchived = site.archivedAt !== null;
  const [archived, setArchived] = useState(wasArchived);
  const canPublishOrPin = !archived && !wasArchived;
  const archiveHintId = useId();
  const publicHintId = useId();
  const monitorHintId = useId();
  const accessHintId = useId();
  const [accessEnabled, setAccessEnabled] = useState(site.hasAccessPassword);
  const [accessPassword, setAccessPassword] = useState("");
  const [weigh, setWeigh] = useState(String(site.weigh));
  const [error, setError] = useState("");
  function change<K extends keyof AdminSiteInput>(key: K, next: AdminSiteInput[K]) { setValue((previous) => ({ ...previous, [key]: next })); setError(""); }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (busy) return;
    const nextAccessPassword = !accessEnabled ? null : accessPassword ? accessPassword : site.hasAccessPassword ? undefined : "";
    if (nextAccessPassword === "") { setError("请设置访问密码"); return; }
    const parsed = adminSiteInput.safeParse({ ...value, tags: collectSiteTags(siteTags),
      archived: archived === wasArchived ? undefined : archived,
      isPublic: canPublishOrPin && value.isPublic, pinned: canPublishOrPin && value.pinned,
      weigh: weigh.trim() ? Number(weigh) : 0, links: value.links.map((url) => /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`),
      ...(nextAccessPassword !== undefined ? { accessPassword: nextAccessPassword } : {}) });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    setBusy(true); setError("");
    try { await api(`admin/sites/${site.id}`, { method: "PUT", body: JSON.stringify(parsed.data) }); }
    catch (err) { setError(err instanceof Error ? err.message : "站点保存失败，请重试。"); setBusy(false); return; }
    setBusy(false); onClose(); await onSaved(parsed.data.name);
  }
  return <form className="form-stack" aria-busy={busy} onSubmit={submit}>
    <fieldset className="account-info-fields form-stack" disabled={busy}>
      <div className="form-row">
        <label className="field">站点名称<Input required maxLength={80} value={value.name} onChange={(event) => change("name", event.target.value)} /></label>
        <div className="field"><span>分类</span><SearchSelect label="分类" value={value.categoryId === null ? "" : String(value.categoryId)} onValueChange={(id) => change("categoryId", id ? Number(id) : null)} disabled={busy} searchPlaceholder="搜索分类…" groupLabel="所属用户的分类" options={flattenCategories(categories).map(({ category, path }) => ({ value: String(category.id), label: path, icon: <CategoryIcon icon={category.icon} size={16} /> }))} shortcuts={[{ value: "", label: "未分类", icon: <Folder size={16} /> }]} /></div>
      </div>
      <label className="field">一句备注<Input maxLength={500} value={value.description} onChange={(event) => change("description", event.target.value)} /></label>
      <SiteTagsField value={siteTags} onChange={setSiteTags} disabled={busy} />
      <div className="settings-options">
        <button type="button" role="switch" aria-label="归档站点" aria-checked={archived} aria-describedby={archiveHintId} onClick={() => { setArchived((current) => !current); setError(""); }}>
          <span><Archive size={18} aria-hidden="true" /><span className="setting-label"><strong>归档站点</strong><small id={archiveHintId}>{archived && wasArchived ? "关闭后保存即可取消归档，不会自动公开或置顶。已开启检测的站点会按 3 天一次继续检测。" : !archived && wasArchived ? "保存后恢复到原分类，站点仍为私有。已开启检测的站点会按 3 天一次继续检测。" : "开启并保存后，站点将移出日常导航和公开页，取消置顶并暂停检测。"}</small></span></span>
          <span>{archived ? "已归档" : "未归档"}<span className="appearance-switch" aria-hidden="true"><span /></span></span>
        </button>
        <button type="button" role="switch" aria-label="公开站点" aria-checked={canPublishOrPin && value.isPublic} aria-describedby={publicHintId} disabled={!canPublishOrPin} onClick={() => change("isPublic", !value.isPublic)}>
          <span><Globe2 size={18} aria-hidden="true" /><span className="setting-label"><strong>公开站点</strong><small id={publicHintId}>{!canPublishOrPin ? "保存取消归档后，可重新公开或置顶。" : "允许未登录访客查看名称、备注、标签和网址。"}</small></span></span>
          <span>{canPublishOrPin && value.isPublic ? "公开" : "私有"}<span className="appearance-switch" aria-hidden="true"><span /></span></span>
        </button>
        <button type="button" role="switch" aria-label="是否检测" aria-checked={value.monitor} aria-describedby={monitorHintId} disabled={busy} onClick={() => change("monitor", !value.monitor)}>
          <span><Activity size={18} aria-hidden="true" /><span className="setting-label"><strong>是否检测</strong><small id={monitorHintId}>{archived ? "归档期间不检测。取消归档后，已开启的站点按 3 天一次继续检测。" : "开启后，定时任务检查全部网址入口。检测完成后，3 天内不再重复检测。"}</small></span></span>
          <span>{value.monitor ? "已开启" : "未开启"}<span className="appearance-switch" aria-hidden="true"><span /></span></span>
        </button>
        <button type="button" role="switch" aria-label="访问密码" aria-checked={accessEnabled} aria-describedby={accessHintId} disabled={busy} onClick={() => { setAccessEnabled((current) => !current); setError(""); }}>
          <span><LockKeyhole size={18} aria-hidden="true" /><span className="setting-label"><strong>访问密码</strong><small id={accessHintId}>站点仍正常显示。打开网址前需要验证；公开站点的访客也要输入。</small></span></span>
          <span>{accessEnabled ? "已开启" : "未开启"}<span className="appearance-switch" aria-hidden="true"><span /></span></span>
        </button>
      </div>
      {accessEnabled && <label className="field">访问密码{site.hasAccessPassword && <span className="optional">留空则保留</span>}
        <Input type="password" autoComplete="new-password" maxLength={SITE_ACCESS_PASSWORD_MAX_LENGTH} value={accessPassword} disabled={busy} placeholder={site.hasAccessPassword ? "留空则保留当前访问密码" : "打开网址前需要输入的密码"} onChange={(event) => { setAccessPassword(event.target.value); setError(""); }} />
      </label>}
      <fieldset className="form-section"><legend><Link2 size={15} />网址入口 <span>{value.links.length}</span></legend>
        <div className="url-inputs">{value.links.map((url, index) => <div className="admin-site-url-row" key={index}>
          <label className="url-entry"><span className="url-entry-label">网址 {index + 1}{index === 0 && value.links.length > 1 && "（默认）"}</span><Input required maxLength={2048} placeholder="https://example.com" value={url} onChange={(event) => change("links", value.links.map((item, i) => i === index ? event.target.value : item))} /></label>
          <Button type="button" variant="ghost" size="icon" aria-label={`移除网址 ${index + 1}`} disabled={busy || value.links.length === 1} onClick={() => change("links", value.links.filter((_, i) => i !== index))}><X size={16} /></Button>
        </div>)}</div>
        {value.links.length < 20 && <Button type="button" variant="ghost" size="sm" className="add-link-button" onClick={() => change("links", [...value.links, ""])}><Plus size={15} />添加网址入口</Button>}
      </fieldset>
      <label className="field">排序值<Input type="number" step={1} min={-2147483648} max={2147483647} value={weigh} onChange={(event) => { setWeigh(event.target.value); setError(""); }} /></label>
      <label className="checkbox-field"><input type="checkbox" checked={canPublishOrPin && value.pinned} disabled={!canPublishOrPin} onChange={(event) => change("pinned", event.target.checked)} />置顶站点</label>
    </fieldset>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>取消</Button><Button type="submit" disabled={busy}>{busy && <Loader2 size={15} className="spin" />}{busy ? "正在保存…" : "保存修改"}</Button></div>
  </form>;
}
