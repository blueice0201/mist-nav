"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Archive, ArchiveRestore, History, KeyRound, Loader2, MousePointer2, Pencil, Pin, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SiteIcon } from "./site-icon";
import { CategoryIcon } from "./category-icon";
import { api, domainOf } from "@/lib/utils";
import type { Credential, Site, SiteClick, VaultData } from "@/lib/types";
import { MonitorStatus } from "./monitor-status";
import { SiteTotpPanel } from "./site-totp-panel";
import { SiteDetailLinks, SiteLinkQr } from "./site-detail-links";
import { SiteTags } from "./site-tags";
import { SecretPanel } from "./secret-panel";

type DetailPanel = { kind: "history" } | { kind: "qr"; index: number; pinned: boolean };

function SiteStatistics({ site, expanded, onToggle }: { site: Site; expanded: boolean; onToggle: () => void }) {
  const historyId = useId();
  const [records, setRecords] = useState<SiteClick[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<SiteClick[]>(`sites/${site.id}/clicks`, { signal: controller.signal }).then((value) => {
      if (!controller.signal.aborted) { setRecords(value); setFailed(false); }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [site.id, site.clickCount, retry]);
  function date(value: number) { return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(value); }
  return <section className="detail-section site-statistics">
    <div className="detail-section-heading"><h3><MousePointer2 size={15} />点击统计</h3><div className="click-statistics-actions"><span>累计 {site.clickCount.toLocaleString("zh-CN")} 次</span><Tooltip content={expanded ? "收起最近点击记录" : "展开最近点击记录"}><Button type="button" variant="ghost" size="icon" className="click-history-toggle" aria-label={expanded ? "收起最近点击记录" : "展开最近点击记录"} aria-expanded={expanded} aria-controls={historyId} onClick={onToggle}><History size={16} /></Button></Tooltip></div></div>
    {site.lastClickedAt !== null && <p className="field-help">最近点击：{date(site.lastClickedAt)}</p>}
    <div className="click-history" id={historyId} hidden={!expanded} role="region" aria-label="最近点击记录">
      {failed ? <p className="click-history-status" role="alert">记录加载失败 <button type="button" onClick={() => setRetry((value) => value + 1)}>重试</button></p> : records === null ? <p className="click-history-status" role="status">正在加载…</p> : records.length ? <ol>{records.map((record) => <li key={record.id}><Tooltip content={record.url} overflowOnly><span className="click-record-link">{record.linkLabel || domainOf(record.url)}<small>{domainOf(record.url)}</small></span></Tooltip><div className="click-record-meta"><span className="click-record-user"><UserRound size={11} aria-hidden="true" /><Tooltip content={record.username || "未知用户"} overflowOnly><span>{record.username || "未知用户"}</span></Tooltip></span><time dateTime={new Date(record.clickedAt).toISOString()}>{date(record.clickedAt)}</time></div></li>)}</ol> : <p className="click-history-status">暂无点击记录</p>}
    </div>
  </section>;
}

export function SiteDetail({ site, data, readOnly = false, onClose, onEdit, onViewCredential, onPin, onArchive, onVisit }: { site: Site; data: VaultData; readOnly?: boolean; onClose: () => void; onEdit: () => void; onViewCredential: (credential?: Credential) => void; onPin: () => Promise<void>; onArchive: () => Promise<void>; onVisit: (url: string, event: { preventDefault(): void }) => void }) {
  const [open, setOpen] = useState(true);
  const [panel, setPanel] = useState<DetailPanel | null>(null);
  const qrId = useId();
  const qrTriggerRef = useRef<HTMLButtonElement>(null);
  const qr = panel?.kind === "qr" ? panel : null;
  const qrUrl = qr ? site.links[qr.index] : undefined;
  const archiveTriggerRef = useRef<HTMLButtonElement>(null);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const archived = site.archivedAt !== null;
  const archiveLabel = archived ? "取消归档" : "归档站点";
  function handleArchiveClick() {
    if (archiveBusy) return;
    if (archived) { void changeArchive(); return; }
    setArchiveError("");
    setArchiveConfirmOpen(true);
  }
  async function changeArchive() {
    if (archiveBusy) return;
    setArchiveBusy(true);
    setArchiveError("");
    try {
      await onArchive();
      setArchiveConfirmOpen(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "未能更新归档状态";
      if (archived) toast.error(message);
      else setArchiveError(message);
    } finally { setArchiveBusy(false); }
  }
  const category = data.categories.find((item) => item.id === site.categoryId);
  const hasSiteLogin = Boolean(site.loginUsername || site.hasLoginPassword);
  // Keep the selected site mounted until Radix finishes the exit animation.
  return <Dialog open={open} onOpenChange={setOpen}><DialogContent drawer className="site-detail" onCloseAutoFocus={onClose}>
    <div className="detail-intro">
      <div className="detail-heading"><SiteIcon site={site} large /><div className="detail-heading-copy">
        <div className="dialog-title-row"><Tooltip content={site.name} overflowOnly><DialogTitle tabIndex={0}>{site.name}</DialogTitle></Tooltip><DialogClose className="dialog-close" aria-label="关闭"><X size={19} /></DialogClose></div>
        <div className="detail-meta-row"><div className="detail-category">{category && <CategoryIcon icon={category.icon} size={13} />}<span>{readOnly ? "公开" : category?.name || "未分类"}</span></div>{!readOnly && <div className="detail-tools"><Button variant="secondary" size="sm" onClick={onEdit}><Pencil size={13} aria-hidden="true" />编辑</Button>{!archived && <Button variant={site.pinned ? "secondary" : "ghost"} size="sm" aria-pressed={site.pinned} onClick={() => onPin().catch((err) => toast.error(err.message))}><Pin size={13} aria-hidden="true" />{site.pinned ? "取消置顶" : "置顶"}</Button>}
          <Button ref={archiveTriggerRef} type="button" variant="ghost" size="sm" aria-label={archiveLabel} aria-haspopup={archived ? undefined : "dialog"} aria-disabled={archiveBusy} aria-busy={archiveBusy} onClick={handleArchiveClick}>
            {archiveBusy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : archived ? <ArchiveRestore size={13} aria-hidden="true" /> : <Archive size={13} aria-hidden="true" />}
            {archived ? archiveLabel : "归档"}
          </Button>
        </div>}</div>
      </div></div>
      <DialogDescription className="detail-description">{site.description || "暂无描述"}</DialogDescription>
      <SiteTags tags={site.tags} />
    </div>
    <div className="site-detail-body">
    <SiteDetailLinks links={site.links} qrId={qrId} activeIndex={qr?.index ?? null} pinned={qr?.pinned ?? false} onVisit={onVisit}
      onPreview={(index) => setPanel((current) => current?.kind === "qr" && current.index === index ? current : { kind: "qr", index, pinned: false })}
      onPreviewEnd={(index) => setPanel((current) => current?.kind === "qr" && current.index === index && !current.pinned ? null : current)}
      onToggleQr={(index, trigger) => {
        qrTriggerRef.current = trigger;
        setPanel((current) => current?.kind === "qr" && current.index === index && current.pinned ? null : { kind: "qr", index, pinned: true });
      }} />
    <section className="detail-section"><div className="detail-section-heading"><h3>站点状态</h3><MonitorStatus {...site} /></div><p className="field-help">{site.archivedAt !== null ? `归档于 ${new Date(site.archivedAt).toLocaleString("zh-CN")}，站点检测已暂停。` : !site.monitor ? "未开启站点检测。在编辑站点里打开后，定时任务会检查网址，且 3 天内只检测一次。" : site.checkedAt ? `最近检测：${new Date(site.checkedAt).toLocaleString("zh-CN")}` : "已开启检测，等待服务器定时任务首次检测。"}</p>{!archived && site.monitor && site.checkError && <p className="form-error">{site.checkError}</p>}</section>
    {!readOnly && <div className="detail-credentials">
    {site.hasTotp && <SiteTotpPanel key={`${site.id}-${site.updatedAt}`} site={site} />}
    {hasSiteLogin ? <div className="site-login-summary"><div className="detail-section-heading"><h3><KeyRound size={15} />账号密码</h3></div><SecretPanel credential={{ id: site.id, username: site.loginUsername, hasPassword: site.hasLoginPassword }} revealPath={`sites/${site.id}/login`} /></div> : <div className="no-credential"><KeyRound size={20} /><p>这个站点还没有登录信息</p><Button variant="ghost" size="sm" onClick={() => onViewCredential()}>添加或选择凭据</Button></div>}
    </div>}
    {!readOnly && <SiteStatistics site={site} expanded={panel?.kind === "history"} onToggle={() => setPanel((current) => current?.kind === "history" ? null : { kind: "history" })} />}
    {qr && qrUrl && <SiteLinkQr key={`${qr.index}-${qrUrl}`} id={qrId} url={qrUrl} index={qr.index} pinned={qr.pinned} onClose={() => {
      setPanel(null);
      qrTriggerRef.current?.focus();
    }} />}
    </div>
    <div className="detail-bottom"><span className="detail-footnote">{readOnly ? "此站点由所属用户公开分享" : "密码与密钥已加密保存"}</span></div>
  </DialogContent>
    <Dialog open={archiveConfirmOpen} onOpenChange={(value) => { if (!archiveBusy) setArchiveConfirmOpen(value); }}>
      <DialogContent role="alertdialog" className="site-archive-dialog" overlayClassName="site-archive-overlay" aria-busy={archiveBusy}
        onCloseAutoFocus={(event) => { if (archiveTriggerRef.current?.isConnected) { event.preventDefault(); archiveTriggerRef.current.focus(); } }}>
        <DialogHeader title="归档站点" icon={<Archive size={21} className="site-archive-icon" aria-hidden="true" />} description={`确定归档「${site.name}」？`} />
        {archiveError && <p className="form-error" role="alert">{archiveError}</p>}
        <div className="dialog-actions">
          <Button type="button" variant="ghost" disabled={archiveBusy} onClick={() => setArchiveConfirmOpen(false)}>取消</Button>
          <Button type="button" disabled={archiveBusy} onClick={() => void changeArchive()}>{archiveBusy && <Loader2 size={15} className="spin" aria-hidden="true" />}{archiveBusy ? "正在归档…" : "确认归档"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </Dialog>;
}
