"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowDownUp, ArrowUp, Link2, Loader2, LockKeyhole, Pencil, RefreshCw, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MonitorStatus } from "@/components/vault/monitor-status";
import { api } from "@/lib/utils";
import { isNotesAccessLocked } from "@/lib/notes";
import { formatStorageUsage, STORAGE_MB_BYTES } from "@/lib/storage-quota";
import { adminListTitles as titles, adminNotePreview, type AdminNoteArchiveFilter, type AdminNoteDetail, type AdminNoteSortDirection, type AdminNoteSortField, type AdminCertificate, type AdminList, type AdminNote, type AdminSection, type AdminSite, type AdminUser } from "@/lib/admin";
import { AdminPagination } from "./admin-pagination";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { AdminUserDialog } from "./admin-user-dialog";
import { AdminStorageQuotaDialog } from "./admin-storage-quota-dialog";
import { AdminSiteDialog } from "./admin-site-dialog";
import { AdminNoteDialog } from "./admin-note-dialog";
import { AdminNoteShareDialog } from "./admin-note-share-dialog";

type ListColumn = { label: string; className?: string; stacked?: boolean; sortField?: AdminNoteSortField };
type NoteSelection = { note: AdminNote; trigger: HTMLButtonElement };

const noteSortColumns = [
  { label: "创建时间", className: "admin-date", sortField: "createdAt" },
  { label: "更新时间", className: "admin-date", sortField: "updatedAt" },
] as const;

const listColumns: Record<AdminSection, ListColumn[]> = {
  users: [
    { label: "账号信息" }, { label: "个人空间", stacked: true }, { label: "资源统计", stacked: true },
    { label: "状态" }, { label: "证书模块" }, { label: "随手记" },
  ],
  sites: [
    { label: "站点 / 网址入口" }, { label: "所属用户" }, { label: "分类" }, { label: "状态" }, { label: "操作" },
  ],
  certificates: [
    { label: "证书 / 监测地址" }, { label: "所属用户" }, { label: "有效期至", className: "admin-date" },
    { label: "通知邮箱", className: "admin-email" }, { label: "状态 / 最近检测" },
  ],
  notes: [
    { label: "标题 / 正文预览" }, { label: "所属用户" }, { label: "附件数" }, { label: "分享链接" },
    ...noteSortColumns,
  ],
};
const searchPlaceholders = {
  users: "搜索账号、邮箱、空间名称或用户 ID",
  sites: "搜索站点、网址、标签或所属用户",
  certificates: "搜索证书、网址、邮箱或所属用户",
  notes: "搜索笔记标题、ID 或所属用户",
};
const noteArchiveFilters = [["all", "全部"], ["active", "未归档"], ["archived", "已归档"]] as const;
function date(value: number | null) { return value === null ? "—" : new Date(value).toLocaleString("zh-CN", { hour12: false }); }
function Access({ enabled }: { enabled: boolean }) { return <span className={`admin-access ${enabled ? "enabled" : ""}`}>{enabled ? "已授权" : "未授权"}</span>; }

// Both layouts use the same fields and controls. The visually hidden headers still label the mobile cells.
function AdminRecord({ section, cells }: { section: AdminSection; cells: ReactNode[] }) {
  return <tr role="row">{listColumns[section].map(({ label, className, stacked }, index) => <td
    role="cell" key={label} className={className} data-card-stacked={stacked || undefined}
  >
    {index > 0 && <span className="admin-record-label" aria-hidden="true">{label}</span>}
    <div className="admin-record-value">{cells[index]}</div>
  </td>)}</tr>;
}

type UserSwitchProps = {
  checked: boolean;
  label: string;
  text: string;
  locked: boolean;
  busy: boolean;
  onClick: () => void;
};

function UserSwitch({ checked, label, text, locked, busy, onClick }: UserSwitchProps) {
  return <button
    type="button"
    role="switch"
    className="admin-user-switch"
    aria-label={label}
    aria-checked={checked}
    aria-disabled={busy || undefined}
    disabled={locked}
    title={locked ? "受保护账号，不可更改" : undefined}
    onClick={busy ? undefined : onClick}
  >
    <span className="admin-user-switch-track" aria-hidden="true">
      <span className="admin-user-switch-thumb">{locked && <LockKeyhole size={9} />}</span>
    </span>
    <span aria-hidden="true">{text}</span>
  </button>;
}

function UserAccount({ user, disabled, onEdit }: { user: AdminUser; disabled: boolean; onEdit: () => void }) {
  return <>
    <div className="admin-user-account-title">
      <strong>{user.username}</strong>
      <div className="admin-user-account-role">
        <span className="admin-user-role" data-role={user.role}>{user.role === "admin" ? "管理员" : "普通用户"}</span>
        {user.id !== 1 && <Button type="button" className="admin-user-inline-edit" variant="secondary" size="icon" disabled={disabled} aria-label={`编辑 ${user.username}`} title="编辑用户" aria-haspopup="dialog" onClick={onEdit}>
          <Pencil size={13} aria-hidden="true" />
        </Button>}
      </div>
    </div>
    <small className="admin-user-account-meta">
      <span>用户 ID：{user.id}</span>
      <span><span className="admin-user-account-separator" aria-hidden="true">·</span>{user.twoFactorEnabled ? "两步验证已开启" : "两步验证未开启"}</span>
    </small>
    <small>{user.email || "未设置邮箱"}</small>
    <small>注册于 <time className="admin-user-registration" dateTime={new Date(user.createdAt).toISOString()}>{date(user.createdAt)}</time></small>
  </>;
}

function UserStorageQuota({ user, disabled, onEdit }: { user: AdminUser; disabled: boolean; onEdit: () => void }) {
  const limitBytes = user.storageQuotaMb * STORAGE_MB_BYTES;
  const exceeded = user.storageUsedBytes > limitBytes;
  const percent = exceeded ? 100 : limitBytes > 0 ? user.storageUsedBytes / limitBytes * 100 : 0;

  return <div className="admin-user-quota" data-exceeded={exceeded}>
    <div className="admin-user-quota-line">
      <span>已用 <span className="admin-user-quota-value">{formatStorageUsage(user.storageUsedBytes)}</span> / <strong>{user.storageQuotaMb} MB</strong></span>
      <Button type="button" className="admin-user-inline-edit" variant="secondary" size="icon" disabled={disabled} aria-label={`调整 ${user.username} 的空间容量`} title="调整容量" aria-haspopup="dialog" onClick={onEdit}>
        <Pencil size={13} aria-hidden="true" />
      </Button>
    </div>
    <div className="admin-user-quota-track" aria-hidden="true"><span style={{ width: `${percent}%` }} /></div>
  </div>;
}

export function AdminLists({ section, active = true, onAccessChanged }: { section: AdminSection; active?: boolean; onAccessChanged: () => Promise<void> }) {
  const [query, setQuery] = useState(""); const [search, setSearch] = useState(""); const [page, setPage] = useState(1);
  const [archive, setArchive] = useState<AdminNoteArchiveFilter | "all">("all");
  const [sort, setSort] = useState<{ field: AdminNoteSortField; direction: AdminNoteSortDirection }>({ field: "createdAt", direction: "desc" });
  const searchInput = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<AdminList | null>(null); const [loading, setLoading] = useState(true);
  const [error, setError] = useState(""); const [message, setMessage] = useState(""); const [saving, setSaving] = useState<number | null>(null);
  const [editing, setEditing] = useState<AdminUser | null>(null);
  const [quotaTarget, setQuotaTarget] = useState<AdminUser | null>(null);
  const [userUpdateError, setUserUpdateError] = useState("");
  const [viewingNote, setViewingNote] = useState<NoteSelection | null>(null);
  const [viewingShares, setViewingShares] = useState<NoteSelection | null>(null);
  const [editingSite, setEditingSite] = useState<AdminSite | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminSite | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError(""); setUserUpdateError("");
    try {
      const params = new URLSearchParams({ q: search, page: String(page) });
      if (section === "notes") {
        if (archive !== "all") params.set("archive", archive);
        params.set("sort", sort.field);
        params.set("direction", sort.direction);
      }
      const result = await api<AdminList>(`admin/${section}?${params}`, { signal });
      if (!signal?.aborted) setData(result);
    } catch (err) { if (!signal?.aborted) setError(err instanceof Error ? err.message : "列表加载失败，请重试。"); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [section, search, page, archive, sort]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController(); const timer = setTimeout(() => { void load(controller.signal); }, 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [load, active]);
  function updateNoteRow(detail: AdminNoteDetail) {
    const { id, title, locked, updatedAt, archivedAt } = detail;
    const changes = { title, locked, updatedAt, archivedAt, bodyPreview: locked ? "" : adminNotePreview(detail.body), attachmentCount: locked ? null : detail.attachments.length };
    setData((current) => current && {
      ...current,
      items: current.items.map((row) => "bodyPreview" in row && row.id === id ? { ...row, ...changes } : row),
    });
    if (sort.field === "updatedAt") void load();
  }
  const updateShareCount = useCallback((noteId: number, shareCount: number) => {
    setData((current) => current && {
      ...current,
      items: current.items.map((row) => "shareCount" in row && row.id === noteId ? { ...row, shareCount } : row),
    });
  }, []);
  function finishNoteAction(message: string) {
    setViewingNote(null);
    setMessage(message);
    void load();
  }
  function updateUserRow({ id, ...changes }: { id: number } & Partial<Pick<AdminUser, "status" | "certificateAccess" | "notesAccess">>) {
    setData((current) => current && {
      ...current,
      items: current.items.map((row) => "storageQuotaMb" in row && row.id === id ? { ...row, ...changes } : row),
    });
  }
  async function toggleCertificateAccess(user: AdminUser) {
    if (user.id === 1 || saving !== null) return;
    setSaving(user.id); setUserUpdateError(""); setMessage("");
    try {
      const certificateAccess = user.certificateAccess === "enabled" ? "disabled" : "enabled";
      const result = await api<Pick<AdminUser, "id" | "certificateAccess">>(`admin/users/${user.id}/certificate-access`, { method: "PUT", body: JSON.stringify({ certificateAccess }) });
      updateUserRow(result);
      setMessage(`${user.username} 的证书模块${result.certificateAccess === "enabled" ? "已授权" : "已撤销授权"}`);
      await onAccessChanged();
    } catch (err) { setUserUpdateError(err instanceof Error ? err.message : "授权更新失败，请重试。"); }
    finally { setSaving(null); }
  }
  async function toggleNotesAccess(user: AdminUser) {
    if (isNotesAccessLocked(user.id) || saving !== null) return;
    setSaving(user.id); setUserUpdateError(""); setMessage("");
    try {
      const notesAccess = user.notesAccess === "enabled" ? "disabled" : "enabled";
      const result = await api<Pick<AdminUser, "id" | "notesAccess">>(`admin/users/${user.id}/notes-access`, { method: "PUT", body: JSON.stringify({ notesAccess }) });
      updateUserRow(result);
      setMessage(`${user.username} 的随手记${result.notesAccess === "enabled" ? "已授权" : "已撤销授权"}`);
    } catch (err) { setUserUpdateError(err instanceof Error ? err.message : "授权更新失败，请重试。"); }
    finally { setSaving(null); }
  }
  async function toggleStatus(user: AdminUser) {
    if (user.id === 1 || saving !== null) return;
    const status = user.status === 1 ? 0 : 1;
    setSaving(user.id); setUserUpdateError(""); setMessage("");
    try {
      const result = await api<Pick<AdminUser, "id" | "status">>(`admin/users/${user.id}/status`, { method: "PUT", body: JSON.stringify({ status }) });
      updateUserRow(result);
      setMessage(`${user.username} 已${result.status === 1 ? "启用" : "禁用"}`);
      await onAccessChanged();
    } catch (err) { setUserUpdateError(err instanceof Error ? err.message : "用户状态更新失败，请重试。"); }
    finally { setSaving(null); }
  }
  async function removeSite() {
    if (!deleteTarget || saving !== null) return;
    const site = deleteTarget;
    setSaving(site.id); setDeleteError(""); setMessage("");
    try { await api(`admin/sites/${site.id}`, { method: "DELETE" }); }
    catch (err) { setDeleteError(err instanceof Error ? err.message : "站点删除失败，请重试。"); setSaving(null); return; }
    setDeleteTarget(null); setMessage(`${site.name} 已删除`);
    await load(); setSaving(null);
  }
  function renderNoteSortButton(field: AdminNoteSortField, label: string) {
    const direction = sort.field === field ? sort.direction : null;
    const Icon = direction === "asc" ? ArrowUp : direction === "desc" ? ArrowDown : ArrowDownUp;
    const nextDirection = direction === "desc" ? "asc" : "desc";
    const actionLabel = `按${label}${nextDirection === "asc" ? "从早到晚" : "从晚到早"}排序`;

    return <button type="button" className="admin-note-sort" data-direction={direction ?? undefined} title={actionLabel} aria-disabled={loading || undefined}
      onClick={() => {
        if (loading) return;
        setSort({ field, direction: nextDirection });
        setPage(1);
      }}>
      {label}<Icon size={14} aria-hidden="true" />
      <span className="sr-only">{direction === "asc" ? "，从早到晚" : direction === "desc" ? "，从晚到早" : "，未排序"}</span>
    </button>;
  }
  const currentNote = viewingNote && (data?.items.find((row): row is AdminNote =>
    "shareCount" in row && row.id === viewingNote.note.id) ?? viewingNote.note);

  return <section className="admin-management" aria-label={titles[section]}>
    <form className="admin-list-search" onSubmit={(event) => { event.preventDefault(); if (saving !== null) return; setSearch(query.trim()); setPage(1); }}>
      <label className="sr-only" htmlFor={`admin-search-${section}`}>搜索{titles[section]}</label>
      <Input ref={searchInput} id={`admin-search-${section}`} value={query} maxLength={200} onChange={(event) => setQuery(event.target.value)} placeholder={searchPlaceholders[section]} />
      <Button type="submit" size="sm" variant="secondary" disabled={loading || saving !== null}><Search size={14} aria-hidden="true" />搜索</Button>
      <Button type="button" variant="secondary" size="sm" disabled={loading || saving !== null} onClick={() => { void load(); }}><RefreshCw size={14} aria-hidden="true" />刷新</Button>
    </form>
    {section === "notes" && <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="笔记归档状态">
      {noteArchiveFilters.map(([value, label]) => <Button key={value} type="button" size="sm" variant={archive === value ? "secondary" : "ghost"}
        aria-pressed={archive === value} onClick={() => { setArchive(value); setPage(1); setMessage(""); }}>{label}</Button>)}
    </div>}
    {section === "notes" && <div className="admin-note-sort-mobile" role="group" aria-label="笔记排序">
      {noteSortColumns.map(({ label, sortField }) => <Fragment key={sortField}>{renderNoteSortButton(sortField, label)}</Fragment>)}
    </div>}
    {error && <div className="admin-list-error" role="alert"><span>{error}</span><Button variant="ghost" size="sm" onClick={() => { void load(); }}>重试</Button></div>}
    {userUpdateError && <div className="admin-list-error" role="alert">{userUpdateError}</div>}
    <p className="admin-list-message" role="status">{message}</p>
    {loading && (section !== "notes" || !data) ? <div className="admin-list-empty" role="status"><Loader2 className="spin" size={22} />正在加载{titles[section]}…</div> : !error && data && <>
      <div className={`admin-table-scroll${section === "users" ? " admin-users-scroll" : ""}`} tabIndex={0} role="region" aria-label={`${titles[section]}记录`} aria-busy={loading || undefined}>
        <table role="table" className={`admin-table${section === "users" ? " admin-users-table" : ""}`}>
          <thead role="rowgroup"><tr role="row">{listColumns[section].map(({ label, sortField }) => <th role="columnheader" key={label} scope="col"
            aria-sort={sortField === sort.field ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}>
            {sortField ? <>{renderNoteSortButton(sortField, label)}<span className="admin-note-sort-header-label">{label}</span></> : label}
          </th>)}</tr></thead>
          <tbody role="rowgroup">{section === "users" ? (data.items as AdminUser[]).map((user) => <AdminRecord key={user.id} section="users" cells={[
            <UserAccount key="account" user={user} disabled={saving !== null} onEdit={() => setEditing(user)} />,
            <Fragment key="space">
              <strong>{user.spaceName}</strong>
              <small className="admin-user-description">{user.spaceDescription || "未填写空间简介"}</small>
              <small>站点快捷跳转：{user.siteQuickJump ? "已开启" : "未开启"}</small>
              <UserStorageQuota user={user} disabled={saving !== null} onEdit={() => { setMessage(""); setQuotaTarget(user); }} />
            </Fragment>,
            <dl key="stats" className="admin-user-stats">
              <div><dt>站点</dt><dd>{user.siteCount}</dd></div><div><dt>公开站点</dt><dd>{user.publicSiteCount}</dd></div>
              <div><dt>分类</dt><dd>{user.categoryCount}</dd></div><div><dt>证书</dt><dd>{user.certificateCount}</dd></div>
            </dl>,
            <UserSwitch key="status" checked={user.status === 1} label={`${user.username} 的账号状态`}
              text={user.status === 1 ? "启用" : "禁用"} locked={user.id === 1} busy={saving !== null}
              onClick={() => { void toggleStatus(user); }} />,
            <UserSwitch key="certificate-access" checked={user.certificateAccess === "enabled"} label={`${user.username} 的证书模块授权`}
              text={user.certificateAccess === "enabled" ? "已授权" : "未授权"} locked={user.id === 1} busy={saving !== null}
              onClick={() => { void toggleCertificateAccess(user); }} />,
            <UserSwitch key="notes-access" checked={user.notesAccess === "enabled"} label={`${user.username} 的随手记授权`}
              text={user.notesAccess === "enabled" ? "已授权" : "未授权"} locked={isNotesAccessLocked(user.id)} busy={saving !== null}
              onClick={() => { void toggleNotesAccess(user); }} />,
          ]} />) : section === "sites" ? (data.items as AdminSite[]).map((site) => <AdminRecord key={site.id} section="sites" cells={[
            <Fragment key="site">
              <strong>{site.name}</strong>{site.description && <small>{site.description}</small>}
              {site.links.map((url, index) => <a className="admin-table-url" key={`${index}-${url}`} href={url} target="_blank" rel="noopener noreferrer">{url}</a>)}
            </Fragment>,
            site.ownerUsername,
            site.categoryName || "未分类",
            <Fragment key="status"><MonitorStatus {...site} />{site.archivedAt === null && site.checkError && <small className="admin-check-error">{site.checkError}</small>}</Fragment>,
            <div key="actions" className="admin-user-actions">
              <Button variant="secondary" size="sm" disabled={saving !== null} aria-label={`编辑 ${site.name}`} onClick={() => setEditingSite(site)}><Pencil size={13} aria-hidden="true" />编辑</Button>
              <Button variant="secondary" size="sm" className="admin-site-delete" disabled={saving !== null} aria-label={`删除 ${site.name}`} onClick={() => { setDeleteError(""); setDeleteTarget(site); }}><Trash2 size={13} aria-hidden="true" />删除</Button>
            </div>,
          ]} />) : section === "notes" ? (data.items as AdminNote[]).map((note) => {
            const title = note.title.trim() || `笔记 #${note.id}`;
            return <AdminRecord key={note.id} section="notes" cells={[
              <button key="note" type="button" className="admin-note-open" aria-haspopup="dialog" aria-label={`查看 ${title}`}
                onClick={(event) => setViewingNote({ note, trigger: event.currentTarget })}>
                <span className="admin-note-title line-clamp-2">{title}</span>
                {note.archivedAt !== null && <small>已归档</small>}
                <small className="admin-note-preview">{note.locked ? "已设置访问密码" : note.bodyPreview || "无正文"}</small>
              </button>,
              note.ownerUsername,
              note.attachmentCount ?? "—",
              <Button key="shares" type="button" variant="secondary" size="sm" aria-haspopup="dialog"
                aria-label={`查看「${title}」的分享链接，共 ${note.shareCount} 条`}
                onClick={(event) => setViewingShares({ note, trigger: event.currentTarget })}>
                <Link2 size={14} aria-hidden="true" />{note.shareCount}
              </Button>,
              <time key="created-at" dateTime={new Date(note.createdAt).toISOString()}>{date(note.createdAt)}</time>,
              <time key="updated-at" dateTime={new Date(note.updatedAt).toISOString()}>{date(note.updatedAt)}</time>,
            ]} />;
          }) : (data.items as AdminCertificate[]).map((certificate) => <AdminRecord key={certificate.id} section="certificates" cells={[
            <Fragment key="certificate">
              <strong>{certificate.name}</strong>
              <a className="admin-table-url" href={certificate.url} target="_blank" rel="noopener noreferrer">{certificate.url}</a>
              <small>{certificate.issuer || "尚未获取签发机构"}</small>
            </Fragment>,
            <Fragment key="owner">{certificate.ownerUsername}<small><Access enabled={certificate.certificateAccess === "enabled"} />{certificate.certificateAccess === "disabled" && " · 监测已暂停"}</small></Fragment>,
            date(certificate.expiresAt),
            certificate.notifyEmail,
            <Fragment key="status">
              <MonitorStatus {...certificate} />
              {certificate.checkedAt !== null && certificate.status === 2 && <span className="admin-expiring-label" aria-hidden="true">即将过期</span>}
              <small className="admin-date">{date(certificate.checkedAt)}</small>
              {certificate.checkError && <small className="admin-check-error">{certificate.checkError}</small>}
            </Fragment>,
          ]} />)}</tbody>
        </table>
        {data.items.length === 0 && <div className="admin-list-empty">{search ? "没有匹配的记录，请尝试其他关键词。" : `暂无${titles[section].replace("列表", "")}记录。`}</div>}
      </div>
      <AdminPagination page={data.page} pageSize={data.pageSize} total={data.total} disabled={loading || saving !== null} onPageChange={setPage} />
    </>}
    {editing && editing.id !== 1 && <AdminUserDialog key={editing.id} user={editing} onClose={() => setEditing(null)} onSaved={async (username, clearedTwoFactor) => { setMessage(`${username} 的用户信息已更新${clearedTwoFactor ? "，两步验证已清空" : ""}`); await load(); await onAccessChanged(); }} />}
    {quotaTarget && <AdminStorageQuotaDialog key={quotaTarget.id} user={quotaTarget} onClose={() => setQuotaTarget(null)} onSaved={async (quotaMb) => { setMessage(`${quotaTarget.username} 的空间容量已更新为 ${quotaMb} MB`); await load(); }} />}
    {viewingNote && currentNote && <AdminNoteDialog key={currentNote.id} note={currentNote} trigger={viewingNote.trigger}
      onClose={() => setViewingNote(null)} onSaved={updateNoteRow} onNoteChanged={finishNoteAction}
      onShareCountChange={updateShareCount} onReturnFocus={() => searchInput.current?.focus()} />}
    {viewingShares && <AdminNoteShareDialog key={viewingShares.note.id} noteId={viewingShares.note.id}
      noteLabel={`笔记 #${viewingShares.note.id} · 所属用户：${viewingShares.note.ownerUsername}`}
      onClose={() => setViewingShares(null)} onCountChange={updateShareCount}
      onReturnFocus={() => {
        if (viewingShares.trigger.isConnected) viewingShares.trigger.focus();
        else searchInput.current?.focus();
      }} />}
    {editingSite && <AdminSiteDialog key={editingSite.id} site={editingSite} onClose={() => setEditingSite(null)} onSaved={async (name) => { setMessage(`${name} 的站点信息已更新`); await load(); }} />}
    <Dialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open && saving === null) setDeleteTarget(null); }}><DialogContent>
      <DialogHeader title="删除站点" description={`确认删除 ${deleteTarget?.ownerUsername ?? ""} 的站点「${deleteTarget?.name ?? ""}」？站点及其点击记录将永久删除，关联的凭据会保留。`} />
      {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
      <div className="dialog-actions"><Button variant="ghost" disabled={saving !== null} onClick={() => setDeleteTarget(null)}>取消</Button><Button variant="destructive" disabled={saving !== null} onClick={() => { void removeSite(); }}>{saving !== null && <Loader2 size={15} className="spin" />}{saving !== null ? "正在删除…" : "确认删除"}</Button></div>
    </DialogContent></Dialog>
  </section>;
}
