"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Check, ChevronDown, ChevronUp, Copy, Info, KeyRound, Loader2, RefreshCw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { SyncCatalog, SyncState, SyncStatus, SyncTargetUser } from "@/lib/sync";
import { SYSTEM_VERSION } from "@/lib/version";
import { api } from "@/lib/utils";

type KeyStatus = { configured: false; userId: number } | { configured: true; userId: number; prefix: string; createdAt: number; rotatedAt: number | null; lastUsedAt: number | null };
type ModuleName = "categories" | "sites" | "certificates" | "notes";
type Picked = Record<ModuleName, number[]>;
type Progress = { key: string; label: string; state: "ok" | "err"; detail: string };
type SyncMeter = { total: number; done: number; current: string; failed: number };

function syncPercent(meter: SyncMeter) {
  if (!meter.total || meter.done >= meter.total) return meter.total ? 100 : 0;
  return Math.floor((meter.done / meter.total) * 100);
}

const emptyPicked = (): Picked => ({ categories: [], sites: [], certificates: [], notes: [] });
const keyHint = "同步密钥是本站级别的密钥，交给要写入本站的另一套 mist。密钥只显示一次。轮换后旧密钥立即失效。";
const syncSecretStorageKey = "mist:admin-sync-secret";
const targetHint = "填写对方 mist 的站点地址。本机、局域网和 Docker 内部地址可以使用 HTTP，公网地址请使用 HTTPS。";
const syncHint = `1、勾选站点时会带上它的分类。\n2、账号密码和验证器会先加密再传输，接收后用对方账号密钥重新加密。\n3、笔记会带上正文和 20MB 以内的附件记录，访问密码不会带走。\n4、VPS、Docker 和 Cloudflare 使用同一系统版本 ${SYSTEM_VERSION}，版本不同时对方会拒绝同步。\n5、同一接收方站点只更新已有副本，换一个站点会另外插入一份。`;

function Hint({ label, content }: { label: string; content: string }) {
  return <Tooltip className="sync-hint-tooltip" content={content}><button type="button" className="sync-hint" aria-label={label}><Info size={14} /></button></Tooltip>;
}

function Choice({ checked, label, title, onChange, disabled }: { checked: boolean; label: string; title?: string; onChange: () => void; disabled?: boolean }) {
  return <label className={cn("checkbox-field", disabled && "is-disabled")} title={title}><input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} /><span>{label}</span></label>;
}

function stamp(value: number | null) {
  if (!value) return "尚未使用";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function ancestorIds(categories: SyncCatalog["categories"], id: number) {
  const byId = new Map(categories.map((item) => [item.id, item]));
  const ids: number[] = [];
  const seen = new Set<number>();
  let current: number | null = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    ids.push(current);
    current = byId.get(current)?.parentId ?? null;
  }
  return ids;
}

function stateLabel(state?: SyncState) {
  if (state === "synced") return " · 已同步";
  if (state === "changed") return " · 有更改";
  if (state === "new") return " · 未同步";
  return "";
}

function categoryLabel(categories: SyncCatalog["categories"], id: number) {
  const byId = new Map(categories.map((item) => [item.id, item]));
  const names: string[] = [];
  const seen = new Set<number>();
  let current: number | null = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    const row = byId.get(current);
    if (!row) break;
    names.unshift(row.name);
    current = row.parentId;
  }
  return names.join(" / ");
}

function orderedCategories(categories: SyncCatalog["categories"], ids: number[]) {
  const selected = new Set(ids);
  const byId = new Map(categories.map((item) => [item.id, item]));
  const depth = (id: number, seen = new Set<number>()): number => {
    const parent = byId.get(id)?.parentId;
    if (!parent || !selected.has(parent) || seen.has(id)) return 0;
    seen.add(id);
    return depth(parent, seen) + 1;
  };
  return [...ids].sort((left, right) => depth(left) - depth(right) || left - right);
}

function ascendingIds(ids: number[]) {
  return [...ids].sort((left, right) => left - right);
}

export function SyncPanel() {
  const [keyStatus, setKeyStatus] = useState<KeyStatus | null>(null);
  const [secret, setSecret] = useState(() => {
    try { return window.sessionStorage.getItem(syncSecretStorageKey) ?? ""; }
    catch { return ""; }
  });
  const [loaded, setLoaded] = useState<{ query: string; catalog: SyncCatalog } | null>(null);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [targetUrl, setTargetUrl] = useState("");
  const [peer, setPeer] = useState("");
  const [token, setToken] = useState("");
  const [picked, setPicked] = useState<Picked>(emptyPicked);
  const [openLists, setOpenLists] = useState<Record<ModuleName, boolean>>({ categories: true, sites: true, certificates: true, notes: true });
  const [selectedOwner, setSelectedOwner] = useState<number | "">("");
  const [targetUsers, setTargetUsers] = useState<SyncTargetUser[]>([]);
  const [targetUserId, setTargetUserId] = useState<number | "">("");
  const [progress, setProgress] = useState<Progress[]>([]);
  const [meter, setMeter] = useState<SyncMeter | null>(null);
  const [summary, setSummary] = useState("");
  const [syncOpen, setSyncOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"rotate" | "revoke" | null>(null);
  const progressListRef = useRef<HTMLUListElement>(null);

  const params = new URLSearchParams({ section: selectedOwner === "" ? "first" : String(selectedOwner) });
  if (peer) params.set("target", peer);
  if (targetUserId !== "") params.set("targetUserId", String(targetUserId));
  const query = params.toString();
  const catalog = loaded?.query === query ? loaded.catalog : null;
  const ownerId = selectedOwner || catalog?.users[0]?.id || "";

  useEffect(() => {
    const controller = new AbortController();
    api<KeyStatus>("admin/sync/key", { signal: controller.signal }).then(status => {
      if (!controller.signal.aborted) setKeyStatus(status);
    }).catch(err => { if (!controller.signal.aborted) toast.error(err.message); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api<SyncCatalog>(`admin/sync/catalog?${query}`, { signal: controller.signal }).then(items => {
      if (!controller.signal.aborted) setLoaded({ query, catalog: items });
    }).catch(err => { if (!controller.signal.aborted) toast.error(err.message); });
    return () => controller.abort();
  }, [query, catalogVersion]);

  function saveSecret(value: string) {
    setSecret(value);
    try {
      if (value) window.sessionStorage.setItem(syncSecretStorageKey, value);
      else window.sessionStorage.removeItem(syncSecretStorageKey);
    } catch { /* The key is still available in this panel. */ }
  }

  useEffect(() => {
    const list = progressListRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
  }, [progress.length]);

  async function changeKey(action: "generate" | "rotate") {
    setBusy(true);
    try {
      const result = await api<{ secret: string }>("admin/sync/key", { method: "POST", body: JSON.stringify({ action }) });
      saveSecret(result.secret);
      toast.success(action === "rotate" ? "同步密钥已轮换，请立即复制。旧密钥已失效。" : "同步密钥已生成，请立即复制。离开后无法再次查看。");
      setKeyStatus(await api<KeyStatus>("admin/sync/key"));
    } catch (err) { toast.error(err instanceof Error ? err.message : "密钥操作失败"); }
    finally { setBusy(false); }
  }

  async function revokeKey() {
    setBusy(true);
    try {
      const result = await api<KeyStatus>("admin/sync/key", { method: "DELETE" });
      saveSecret("");
      setKeyStatus(result);
      toast.success("同步密钥已停用。");
    } catch (err) { toast.error(err instanceof Error ? err.message : "停用失败"); }
    finally { setBusy(false); }
  }

  async function copySecret() {
    try { await navigator.clipboard.writeText(secret); toast.success("同步密钥已复制。"); }
    catch { toast.error("复制失败，请手动选择密钥。"); }
  }

  async function connect() {
    setBusy(true);
    try {
      const result = await api<{ spaceName: string; peer: string; users: SyncTargetUser[] }>("admin/sync/connect", { method: "POST", body: JSON.stringify({ targetUrl, token }) });
      setPeer(result.peer);
      setTargetUsers(result.users ?? []);
      setTargetUserId((current) => {
        if (current !== "" && result.users.some((user) => user.id === current)) return current;
        return result.users[0]?.id ?? "";
      });
      setCatalogVersion(version => version + 1);
      toast.success(result.spaceName ? `已连接到「${result.spaceName}」。` : "对方站点已接受同步密钥。");
    } catch (err) { toast.error(err instanceof Error ? err.message : "连接失败"); }
    finally { setBusy(false); }
  }

  function toggle(module: ModuleName, id: number, categoryIds: number[] = []) {
    setPicked((current) => {
      const selected = new Set(current[module]);
      const categories = new Set(current.categories);
      if (selected.has(id)) selected.delete(id);
      else if (module === "categories") for (const categoryId of [id, ...categoryIds]) selected.add(categoryId);
      else { selected.add(id); for (const categoryId of categoryIds) categories.add(categoryId); }
      return { ...current, [module]: [...selected], ...(module === "categories" ? {} : { categories: [...categories] }) };
    });
  }

  function toggleAll(module: ModuleName, ids: number[], extras: number[] = []) {
    setPicked((current) => {
      const all = ids.length > 0 && ids.every((id) => current[module].includes(id));
      const next = { ...current, [module]: all ? [] : ids };
      if (!all && extras.length) next.categories = [...new Set([...current.categories, ...extras])];
      return next;
    });
  }

  async function pushSelection() {
    if (!catalog) return;
    const categories = orderedCategories(catalog.categories, picked.categories);
    const jobs: { module: ModuleName; id: number; userId: number; label: string }[] = [
      ...categories.map((id) => { const row = catalog.categories.find((item) => item.id === id); return { module: "categories" as const, id, userId: row ? row.userId : viewerUserId, label: categoryLabel(catalog.categories, id) }; }),
      ...ascendingIds(picked.sites).map((id) => { const row = catalog.sites.find((item) => item.id === id); return { module: "sites" as const, id, userId: row ? row.userId : viewerUserId, label: row?.name || "站点" }; }),
      ...ascendingIds(picked.certificates).map((id) => { const row = catalog.certificates.find((item) => item.id === id); return { module: "certificates" as const, id, userId: row ? row.userId : viewerUserId, label: row?.name || "证书" }; }),
      ...ascendingIds(picked.notes).map((id) => { const row = catalog.notes.find((item) => item.id === id); return { module: "notes" as const, id, userId: row ? row.userId : viewerUserId, label: row?.preview || "笔记" }; }),
    ];
    if (!jobs.length) { toast.error("请先选择要同步的数据"); return; }
    if (ownerId === "") { toast.error("请先选择本端用户"); return; }
    if (targetUserId === "") { toast.error("请先选择接收方用户"); return; }
    setSyncOpen(true);
    setBusy(true);
    setProgress([]);
    setSummary("");
    setMeter({ total: jobs.length, done: 0, current: jobs[0].label, failed: 0 });
    const counts = { created: 0, updated: 0, unchanged: 0 };
    let failed = 0;
    try {
      for (let index = 0; index < jobs.length; index += 1) {
        const job = jobs[index];
        setMeter((current) => current ? { ...current, current: job.label, done: index } : current);
        try {
          const result = await api<{ id: number; status: SyncStatus }>("admin/sync/push", {
            method: "POST",
            body: JSON.stringify({ targetUrl, token, sourceOrigin: window.location.origin, module: job.module, id: job.id, sourceUserId: job.userId || undefined, targetUserId }),
          });
          counts[result.status] += 1;
          const detail = result.status === "unchanged" ? "已是最新" : result.status === "updated" ? "已更新" : "已新增";
          setProgress((current) => [...current, { key: `${job.module}-${job.id}`, label: job.label, state: "ok", detail }]);
        } catch (err) {
          failed += 1;
          setProgress((current) => [...current, { key: `${job.module}-${job.id}`, label: job.label, state: "err", detail: err instanceof Error ? err.message : "同步失败" }]);
        }
        setMeter((current) => current ? { ...current, done: index + 1, failed } : current);
      }
      const summaryText = failed
        ? `同步结束，${jobs.length - failed} 条成功，${failed} 条失败。`
        : `同步完成：新增 ${counts.created} 条，更新 ${counts.updated} 条，${counts.unchanged} 条已是最新。`;
      setSummary(summaryText);
      if (failed) toast.error(summaryText); else toast.success(summaryText);
    } finally {
      setBusy(false);
    }
    setCatalogVersion(version => version + 1);
  }

  const percent = meter ? syncPercent(meter) : 0;
  const meterLabel = !meter ? "" : meter.done < meter.total ? `正在同步 ${meter.current}` : meter.failed ? `同步结束，${meter.failed} 条失败` : "同步完成";
  const viewerUserId = keyStatus?.userId ?? 0;
  const targetUser = targetUserId === "" ? null : targetUsers.find((user) => user.id === targetUserId) ?? null;
  const sourceUser = ownerId === "" ? null : catalog?.users.find((user) => user.id === ownerId) ?? null;
  const mappingHint = targetUsers.length === 0 && peer
    ? "接收方没有可用的目标用户，请先在对方站点创建或启用用户。"
    : sourceUser && targetUser
      ? `当前映射：${sourceUser.username} → ${targetUser.username}。数据会写入接收方用户「${targetUser.username}」。`
      : "请选择本端用户和接收端用户后再同步。";
  const categoryIds = catalog?.categories.map((item) => item.id) ?? [];
  const siteIds = catalog?.sites.map((item) => item.id) ?? [];
  const siteCategories = catalog?.sites.flatMap((item) => item.categoryId ? ancestorIds(catalog.categories, item.categoryId) : []) ?? [];
  const statusHint = !keyStatus?.configured ? keyHint : `${keyHint}\n当前密钥 ${keyStatus.prefix}…\n创建于 ${stamp(keyStatus.createdAt)}${keyStatus.rotatedAt ? `\n轮换于 ${stamp(keyStatus.rotatedAt)}` : ""}\n最近使用 ${stamp(keyStatus.lastUsedAt)}`;

  function listBox(module: ModuleName, label: string, title: ReactNode, body: ReactNode) {
    const open = openLists[module];
    return <div className="sync-module">
      <div className="sync-module-head">
        {title}
        <button type="button" className="sync-fold" aria-expanded={open} aria-label={open ? `收起${label}` : `展开${label}`} onClick={() => setOpenLists((current) => ({ ...current, [module]: !current[module] }))}>{open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button>
      </div>
      {open && <div className="sync-box">{body}</div>}
    </div>;
  }

  return <form className="admin-form sync-panel" onSubmit={(event) => event.preventDefault()}>
    <div className="admin-section-heading"><h2>数据同步</h2>
      <p>把选定用户的分类、站点、证书和笔记（含附件）逐条写入另一套 mist。同一接收方站点会更新已有副本，换一个站点会另外插入一份。本机系统版本 {SYSTEM_VERSION}，对方必须相同。</p></div>
    <fieldset className="admin-fields" disabled={busy}>
      <div className="field">
        <div className="sync-label-row"><label>同步密钥</label><Hint label="同步密钥说明" content={statusHint} /></div>
        {!keyStatus?.configured ? <div className="sync-inline"><Button type="button" size="sm" disabled={busy || !keyStatus} onClick={() => void changeKey("generate")}><KeyRound size={14} />生成同步密钥</Button></div> : <div className="sync-inline sync-key-row">
          <Input className="sync-secret" readOnly value={secret || `${keyStatus.prefix}…`} aria-label="同步密钥" onFocus={(event) => event.currentTarget.select()} />
          <Button type="button" variant="outline" size="sm" disabled={!secret} onClick={() => void copySecret()}><Copy size={14} />复制</Button>
          <Button type="button" variant="secondary" size="sm" onClick={() => setConfirm("rotate")}><RefreshCw size={14} />轮换</Button>
          <Button type="button" variant="destructive" size="sm" onClick={() => setConfirm("revoke")}><Trash2 size={14} />停用</Button>
        </div>}
      </div>
      <div className="admin-field-divider" />
      <div className="field">
        <div className="sync-label-row"><label htmlFor="sync-target">接收方站点</label><Hint label="接收方站点说明" content={targetHint} /></div>
        <div className="sync-inline sync-target-row">
          <Input id="sync-target" value={targetUrl} onChange={(event) => { setTargetUrl(event.target.value); setPeer(""); }} placeholder="https://nav.example.com" autoComplete="off" />
          <Input id="sync-token" aria-label="对方同步密钥" value={token} onChange={(event) => setToken(event.target.value)} placeholder="对方同步密钥" autoComplete="off" spellCheck={false} />
          <Button type="button" variant="secondary" size="sm" disabled={busy || !targetUrl || !token} onClick={() => void connect()}>测试连接</Button>
        </div>
      </div>
      {catalog && <>
        <div className="field"><div className="sync-label-row"><label>选择同步用户和同步数据</label><Hint label="同步规则" content={syncHint} />
          <div className="sync-inline sync-owner-row">
            <SearchSelect label="本端用户" value={ownerId === "" ? "" : String(ownerId)} onValueChange={(value) => { setPicked(emptyPicked()); setSelectedOwner(value === "" ? "" : Number(value)); }} options={catalog.users.map((user) => ({ value: String(user.id), label: user.username, description: `用户 ID：${user.id}` }))} placeholder="选择本端用户" searchPlaceholder="搜索用户…" disabled={busy} />
            <span className="sync-owner-arrow" aria-hidden="true" title="本端 → 远端"><ArrowRight size={15} strokeWidth={2.4} /></span>
            <SearchSelect label="接收端用户" value={targetUserId === "" ? "" : String(targetUserId)} onValueChange={(value) => setTargetUserId(value === "" ? "" : Number(value))} options={targetUsers.map((user) => ({ value: String(user.id), label: user.spaceName || user.username, description: `用户 ID：${user.id}（${user.username}）` }))} placeholder="选择接收方用户" searchPlaceholder="搜索接收方用户…" disabled={busy} />
          </div>
        </div>
          {mappingHint && <p className="field-help">{mappingHint}</p>}
          {listBox("categories", "分类", <Choice checked={categoryIds.length > 0 && categoryIds.every((id) => picked.categories.includes(id))} label="全部分类" onChange={() => toggleAll("categories", categoryIds)} />, <div className="sync-grid">{catalog.categories.length ? catalog.categories.map((item) => { const label = `${categoryLabel(catalog.categories, item.id)}${stateLabel(item.syncState)}`; return <Choice key={item.id} checked={picked.categories.includes(item.id)} label={label} title={label} disabled={false} onChange={() => toggle("categories", item.id, ancestorIds(catalog.categories, item.id))} />; }) : <p className="field-help">选定用户下还没有分类。站点可以单独同步，接收后不归入分类。</p>}</div>)}
          {listBox("sites", "站点", <Choice checked={siteIds.length > 0 && siteIds.every((id) => picked.sites.includes(id))} label="全部站点" onChange={() => toggleAll("sites", siteIds, siteCategories)} />, <div className="sync-grid">{catalog.sites.length ? catalog.sites.map((item) => { const label = `${item.name}${item.archived ? " · 已归档" : ""}${item.hasCredential ? " · 含账号" : ""}${item.hasTotp ? " · 含验证器" : ""}${stateLabel(item.syncState)}`; return <Choice key={item.id} checked={picked.sites.includes(item.id)} label={label} title={label} onChange={() => toggle("sites", item.id, item.categoryId ? ancestorIds(catalog.categories, item.categoryId) : [])} />; }) : <p className="field-help">选定用户下还没有站点。</p>}</div>)}
        </div>
        <div className="field">
          {listBox("certificates", "证书", <Choice checked={catalog.certificates.length > 0 && catalog.certificates.every((item) => picked.certificates.includes(item.id))} label="证书" onChange={() => toggleAll("certificates", catalog.certificates.map((item) => item.id))} />, <div className="sync-grid">{catalog.certificates.length ? catalog.certificates.map((item) => { const label = `${item.name} · ${item.url}${stateLabel(item.syncState)}`; return <Choice key={item.id} checked={picked.certificates.includes(item.id)} label={label} title={label} onChange={() => toggle("certificates", item.id)} />; }) : <p className="field-help">选定用户下还没有证书。</p>}</div>)}
        </div>
        <div className="field">
          {listBox("notes", "笔记", <Choice checked={catalog.notes.length > 0 && catalog.notes.every((item) => picked.notes.includes(item.id))} label="笔记" onChange={() => toggleAll("notes", catalog.notes.map((item) => item.id))} />, <div className="sync-grid">{catalog.notes.length ? catalog.notes.map((item) => { const label = `${item.preview.trim() || "（无正文）"}${item.locked ? " · 访问密码不会同步" : ""}${item.attachmentCount ? ` · ${item.attachmentCount} 个附件` : ""}${stateLabel(item.syncState)}`; return <Choice key={item.id} checked={picked.notes.includes(item.id)} label={label} title={label} onChange={() => toggle("notes", item.id)} />; }) : <p className="field-help">选定用户下还没有笔记。</p>}</div>)}
        </div>
      </>}
    </fieldset>
    <div className="sync-run">
      <Button type="button" size="sm" disabled={busy || syncOpen || !targetUrl || !token || ownerId === "" || targetUserId === ""} onClick={() => void pushSelection()}>{busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}{busy ? "同步中" : "开始同步"}</Button>
    </div>
    <Dialog open={syncOpen} onOpenChange={(open) => { if (!open && busy) return; setSyncOpen(open); }}>
      <DialogContent className="sync-progress-dialog" initialFocus="content" aria-busy={busy} onPointerDownOutside={(event) => event.preventDefault()} onInteractOutside={(event) => event.preventDefault()} onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}>
        <DialogHeader title="数据同步" description={busy ? "正在写入对方站点，完成前无法关闭。" : summary || meterLabel} closeDisabled={busy} />
        {meter && <div className="sync-meter">
          <div className="sync-meter-row">
            <span className="sync-meter-label" title={meterLabel}>{meterLabel}</span>
            <span className="sync-meter-percent">{percent}%</span>
          </div>
          <div className="sync-meter-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`已完成 ${meter.done} / ${meter.total}`} aria-label="同步进度">
            <div className={meter.done >= meter.total && meter.failed ? "sync-meter-fill is-failed" : "sync-meter-fill"} style={{ width: `${percent}%` }} />
          </div>
        </div>}
        {progress.length > 0 && <ul className="sync-list" ref={progressListRef}>{progress.map((item) => <li key={item.key} className={item.state === "err" ? "sync-choice is-err" : "sync-choice"}>{item.state === "ok" ? <Check size={14} /> : <X size={14} />}{item.label} · {item.detail}</li>)}</ul>}
      </DialogContent>
    </Dialog>
    <Dialog open={confirm !== null} onOpenChange={(open) => { if (!open) setConfirm(null); }}>
      <DialogContent>
        <DialogHeader title={confirm === "revoke" ? "停用同步密钥" : "轮换同步密钥"} description={confirm === "revoke" ? "停用后，对方将无法再向本账号写入数据。" : "轮换后，旧同步密钥会立即失效。已经拿到旧密钥的站点将无法继续写入。"} />
        <div className="dialog-actions">
          <Button type="button" variant="ghost" onClick={() => setConfirm(null)}>取消</Button>
          <Button type="button" variant={confirm === "revoke" ? "destructive" : "default"} onClick={() => { const action = confirm; setConfirm(null); if (action === "rotate") void changeKey("rotate"); if (action === "revoke") void revokeKey(); }}>{confirm === "revoke" ? "停用" : "轮换密钥"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </form>;
}
