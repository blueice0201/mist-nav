"use client";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronLeft, ChevronRight, FileKey2, ListFilter, Loader2, Pencil, Plus, RefreshCw, Search, Settings, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputSweep } from "@/components/ui/input-sweep";
import { ExpandableSearch, type ExpandableSearchHandle } from "@/components/ui/expandable-search";
import { SearchSelect } from "@/components/ui/search-select";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import type { Certificate, CertificateInput } from "@/lib/types";
import { api } from "@/lib/utils";
import { MonitorStatus } from "./monitor-status";

const certificateChecksDisabled = typeof process !== "undefined" && process.env.MIST_DEPLOY_TARGET === "cloudflare";
const statusOptions = [{ value: "all", label: "全部状态" }, { value: "1", label: "正常" }, { value: "2", label: "即将过期" }, { value: "0", label: "异常" }, { value: "pending", label: "待检测" }];
const searchPlaceholder = "搜索证书、域名或通知邮箱…";
const mobileQuery = "(max-width: 760px)";
const toolLabels = { settings: "证书设置", search: "搜索证书", filter: "证书状态筛选" };

function MobileCertificateTools({ searchRef, search, onSearchChange, status, onStatusChange, onAdd }: {
  searchRef: Ref<ExpandableSearchHandle>; search: string; onSearchChange: (value: string) => void;
  status: string; onStatusChange: (value: string) => void; onAdd: () => void;
}) {
  const [page, setPage] = useState<keyof typeof toolLabels | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const openingForm = useRef(false);
  const statusLabel = statusOptions.find((option) => option.value === status)?.label;

  useImperativeHandle(searchRef, () => ({ focus() {
    if (input.current) input.current.focus({ preventScroll: true });
    else setPage("search");
  } }), []);
  useLayoutEffect(() => {
    if (page) (input.current ?? content.current?.querySelector("button"))?.focus({ preventScroll: true });
  }, [page]);
  useEffect(() => {
    if (!page) return;
    const media = window.matchMedia(mobileQuery);
    const closeOnDesktop = () => { if (!media.matches) setPage(null); };
    media.addEventListener("change", closeOnDesktop);
    return () => media.removeEventListener("change", closeOnDesktop);
  }, [page]);

  return <Popover.Root open={page !== null} onOpenChange={(open) => setPage(open ? "settings" : null)}>
    <Popover.Trigger className="mobile-site-tools-trigger mobile-certificate-tools-trigger" aria-label="证书设置">
      <Settings size={20} strokeWidth={1.8} aria-hidden="true" />
      {(search.trim() || status !== "all") && <span className="mobile-site-tools-dot" aria-hidden="true" />}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content ref={content} className="mobile-site-tools-menu mobile-certificate-tools-menu" data-page={page} aria-label={page ? toolLabels[page] : undefined} align="end" sideOffset={8} collisionPadding={12}
        onOpenAutoFocus={(event) => {
          if (input.current) { event.preventDefault(); input.current.focus({ preventScroll: true }); }
        }}
        onCloseAutoFocus={(event) => {
          if (openingForm.current) event.preventDefault();
          openingForm.current = false;
        }}>
        {page === "settings" ? <div key={page} className="mobile-site-tools-items">
          <button type="button" onClick={() => setPage("search")}>
            <Search size={17} aria-hidden="true" /><span>搜索</span>{search.trim() && <small>{search.trim()}</small>}<ChevronRight size={15} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setPage("filter")}>
            <ListFilter size={17} aria-hidden="true" /><span>筛选</span><small>{statusLabel}</small><ChevronRight size={15} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => { openingForm.current = true; setPage(null); onAdd(); }}>
            <Plus size={17} aria-hidden="true" /><span>添加证书</span>
          </button>
        </div> : page && <div key={page} className="mobile-site-tools-items">
          <button type="button" className="mobile-site-tools-back" aria-label="返回证书设置" onClick={() => setPage("settings")}>
            <ChevronLeft size={17} aria-hidden="true" /><span>{toolLabels[page]}</span>
          </button>
          {page === "search" ? <form className="mobile-certificate-search" role="search" onSubmit={(event) => { event.preventDefault(); setPage(null); }}>
            <div className="search-box">
              <Search size={17} aria-hidden="true" />
              <input ref={input} type="text" inputMode="search" enterKeyHint="search" aria-label="搜索证书" placeholder={searchPlaceholder} value={search} onChange={(event) => onSearchChange(event.target.value)} />
              <button type="button" className="mobile-certificate-search-clear" aria-label="清空证书搜索" disabled={!search} onClick={() => { onSearchChange(""); input.current?.focus({ preventScroll: true }); }}><X size={16} aria-hidden="true" /></button>
              <InputSweep />
            </div>
            <button type="submit" className="mobile-certificate-search-close">收起</button>
          </form> : statusOptions.map(({ value, label }) => <button type="button" key={value} aria-pressed={value === status} onClick={() => { onStatusChange(value); setPage(null); }}>
            <span>{label}</span>{value === status && <Check size={16} aria-hidden="true" />}
          </button>)}
        </div>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

function date(value: number | null, empty = "等待检测") { return value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : empty; }
function CertificateForm({ certificate, defaultEmail, onClose, onSave }: { certificate?: Certificate; defaultEmail: string; onClose: () => void; onSave: (input: CertificateInput, id?: number) => Promise<void> }) {
  const [draft, setDraft] = useState<CertificateInput>({ name: certificate?.name || "", url: certificate?.url || "", notifyEmail: certificate ? certificate.notifyEmail : defaultEmail });
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setError("");
    setBusy(true);
    try { await onSave(draft, certificate?.id); onClose(); }
    catch (err) { setError(err instanceof Error ? err.message : "保存失败，请重试"); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={(open) => !open && !busy && onClose()}><DialogContent className="certificate-dialog dialog-fixed-header"><DialogHeader title={certificate ? "编辑证书" : "添加证书"} description={certificateChecksDisabled ? "Cloudflare 部署已禁用证书检测，保存后不会读取证书或发送到期提醒。" : "自动读取 HTTPS 服务的证书，无需上传私钥。"} />
    <div className="dialog-scroll-body">
    <form onSubmit={submit} className="form-stack"><fieldset disabled={busy} className="admin-fields">
      <label className="field">证书名称<Input required autoFocus maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="例如：公司官网" /></label>
      <label className="field">HTTPS 地址<Input required maxLength={2048} value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} placeholder="example.com 或 https://example.com" /><span className="field-help">可直接填写域名，保存时自动补全为 HTTPS 地址；HTTP 地址会自动转为 HTTPS。支持自定义端口，例如 example.com:8443。</span></label>
      <label className="field">通知邮箱（选填）<Input type="email" maxLength={320} value={draft.notifyEmail} onChange={(e) => setDraft({ ...draft, notifyEmail: e.target.value })} placeholder={certificateChecksDisabled ? "会保存，但不会发送提醒" : "留空则不发送邮件提醒"} /><span className="field-help">{certificateChecksDisabled ? "通知邮箱会一并保存。Cloudflare 部署不会发送到期提醒。" : "填写通知邮箱后，进入 7 天、3 天、1 天内到期及已过期时，各发送一次提醒。"}</span></label>
    </fieldset>{error && <p className="form-error" role="alert">{error}</p>}<div className="dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>取消</Button><Button type="submit" disabled={busy}>{busy && <Loader2 size={15} className="spin" />}保存证书</Button></div></form>
    </div>
  </DialogContent></Dialog>;
}
export function CertificatePanel({ certificates, userEmail, refresh, searchRef, mobileToolsSlot, mobileToolsKey }: { certificates: Certificate[]; userEmail: string; refresh: () => Promise<void>; searchRef?: Ref<ExpandableSearchHandle>; mobileToolsSlot: HTMLDivElement | null; mobileToolsKey: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(timer); }, []);
  const [form, setForm] = useState<{ certificate?: Certificate } | null>(null);
  const [removing, setRemoving] = useState<Certificate | null>(null);
  const [checkingId, setCheckingId] = useState<number | null>(null);
  const checking = useRef(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const desktopSearch = useRef<ExpandableSearchHandle>(null);
  const mobileSearch = useRef<ExpandableSearchHandle>(null);
  useImperativeHandle(searchRef, () => ({ focus() {
    const handle = window.matchMedia(mobileQuery).matches ? mobileSearch : desktopSearch;
    handle.current?.focus();
  } }), []);
  const query = search.trim().toLowerCase();
  const hasFilters = !!query || statusFilter !== "all";
  const rows = certificates.filter((item) =>
    (statusFilter === "all" || (item.checkedAt === null ? statusFilter === "pending" : String(item.status) === statusFilter)) &&
    [item.name, item.url, item.notifyEmail].some((value) => value.toLowerCase().includes(query))
  ).sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) || b.id - a.id);
  async function save(input: CertificateInput, id?: number) {
    await api(id ? `certificates/${id}` : "certificates", { method: id ? "PUT" : "POST", body: JSON.stringify(input) });
    await refresh(); toast.success(id ? "证书已更新" : certificateChecksDisabled ? "证书已添加" : "证书已添加，等待定时检测");
  }
  async function remove() {
    if (!removing) return;
    setBusy(true); setError("");
    try { await api(`certificates/${removing.id}`, { method: "DELETE" }); await refresh(); setRemoving(null); toast.success("证书已删除"); }
    catch (err) { setError(err instanceof Error ? err.message : "删除失败，请重试"); }
    finally { setBusy(false); }
  }
  async function check(certificate: Certificate) {
    if (checking.current) return;
    checking.current = true; setCheckingId(certificate.id);
    try {
      const result = await api<Certificate>(`certificates/${certificate.id}/check`, { method: "POST" });
      await refresh(); setNow(Date.now());
      if (result.status === 1) toast.success(`「${certificate.name}」检测完成，证书正常`);
      else if (result.status === 2) toast.warning(`「${certificate.name}」即将过期，请及时续期`);
      else toast.error(`「${certificate.name}」检测异常：${result.checkError || "请查看检测结果"}`);
    } catch (err) { toast.error(err instanceof Error ? err.message : "检测失败，请重试"); }
    finally { checking.current = false; setCheckingId(null); }
  }
  return <section className="certificate-panel" aria-label="证书监测">
    {mobileToolsSlot && createPortal(<MobileCertificateTools key={mobileToolsKey} searchRef={mobileSearch} search={search} onSearchChange={setSearch} status={statusFilter} onStatusChange={setStatusFilter} onAdd={() => setForm({})} />, mobileToolsSlot)}
    <div className="workspace-heading certificate-heading">
      <div className="certificate-title">
        <h1>证书监测</h1>
        {certificateChecksDisabled && <span className="certificate-check-note">证书检测已禁用</span>}
      </div>
      <div className="panel-search-actions">
        <ExpandableSearch ref={desktopSearch} subject="证书" placeholder={searchPlaceholder} value={search} onValueChange={setSearch} />
        <SearchSelect label="证书状态筛选" value={statusFilter} onValueChange={setStatusFilter} searchable={false} align="end" className="certificate-status-filter" contentClassName="certificate-status-options" options={statusOptions} />
        <Button size="sm" onClick={() => setForm({})}><Plus size={15} aria-hidden="true" />添加证书</Button>
      </div>
    </div>
    {rows.length ? <div className="certificate-list">{rows.map((item) => <article className="certificate-row" key={item.id} aria-busy={checkingId === item.id}>
      <div className="certificate-row-heading"><div><h2><FileKey2 size={18} />{item.name}</h2><a href={item.url} target="_blank" rel="noopener noreferrer">{item.url}</a></div><MonitorStatus {...item} pendingLabel={certificateChecksDisabled ? "已禁用" : undefined} pendingDetail={certificateChecksDisabled ? "Cloudflare 部署已禁用证书检测" : undefined} /></div>
      <dl className="certificate-facts"><div><dt>到期时间</dt><dd>{date(item.expiresAt, certificateChecksDisabled ? "未检测" : "等待检测")}</dd></div><div><dt>签发机构</dt><dd>{item.issuer || (certificateChecksDisabled ? "未检测" : "等待检测")}</dd></div><div><dt>通知邮箱</dt><dd>{item.notifyEmail || "未设置"}</dd></div><div><dt>最近检测</dt><dd>{date(item.checkedAt, certificateChecksDisabled ? "未检测" : "等待检测")}</dd></div></dl>
      {item.checkError && <p className="form-error">{item.checkError}</p>}
      <div className="certificate-row-footer"><span>{item.expiresAt ? item.expiresAt <= now ? "已过期，请尽快续期" : `距到期约 ${Math.ceil((item.expiresAt - now) / 86400000)} 天` : certificateChecksDisabled ? "证书检测已禁用" : "等待首次检测"}</span><div>{!certificateChecksDisabled && <Button size="sm" variant="secondary" disabled={checkingId !== null || busy} aria-label={`${checkingId === item.id ? "正在检测" : "立即检测"} ${item.name}`} onClick={() => void check(item)}>{checkingId === item.id ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}{checkingId === item.id ? "检测中…" : "立即检测"}</Button>}<Button size="sm" variant="ghost" disabled={checkingId === item.id} aria-label={`编辑 ${item.name}`} onClick={() => setForm({ certificate: item })}><Pencil size={14} />编辑</Button><Button size="sm" variant="ghost" className="certificate-delete-button" disabled={checkingId === item.id} aria-label={`删除 ${item.name}`} onClick={() => { setError(""); setRemoving(item); }}><Trash2 size={14} />删除</Button></div></div>
    </article>)}</div> : <div className="empty-state"><FileKey2 size={36} strokeWidth={1.2} /><h2>{hasFilters ? "没有匹配的证书" : certificateChecksDisabled ? "证书检测已禁用" : "为证书设置到期提醒"}</h2><p>{hasFilters ? "试试其他状态、证书名称、域名或邮箱。" : certificateChecksDisabled ? "Cloudflare 部署不读取证书，也不发送到期提醒。仍可保存证书名称、地址和通知邮箱。" : "添加 HTTPS 地址和通知邮箱，及时安排证书续期。"}</p><Button className={hasFilters ? undefined : "certificate-empty-add"} variant="secondary" onClick={() => { if (hasFilters) { setSearch(""); setStatusFilter("all"); } else setForm({}); }}>{hasFilters ? "清空筛选" : "添加第一个证书"}</Button></div>}
    {form && <CertificateForm certificate={form.certificate} defaultEmail={userEmail} onClose={() => setForm(null)} onSave={save} />}
    <Dialog open={!!removing} onOpenChange={(open) => !open && !busy && setRemoving(null)}><DialogContent><DialogHeader title="删除证书" description={certificateChecksDisabled ? `删除「${removing?.name || ""}」后，这条证书记录不再保留。` : `删除「${removing?.name || ""}」后，将停止检测和邮件提醒。`} />{error && <p className="form-error" role="alert">{error}</p>}<div className="dialog-actions"><Button variant="ghost" disabled={busy} onClick={() => setRemoving(null)}>取消</Button><Button disabled={busy} onClick={() => void remove()}>{busy && <Loader2 size={15} className="spin" />}删除证书</Button></div></DialogContent></Dialog>
  </section>;
}
