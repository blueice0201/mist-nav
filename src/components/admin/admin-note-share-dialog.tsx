"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Copy, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { shareExpiryLabel, type NoteLinkSummary } from "@/lib/notes";
import { api, cn } from "@/lib/utils";
import { AdminNoteShareVisitors } from "./admin-note-share-visitors";

type ShareConfirm =
  | { kind: "clear"; linkId: number }
  | { kind: "delete"; linkId: number }
  | { kind: "batch"; ids: number[] };

function confirmCopy(pending: ShareConfirm) {
  if (pending.kind === "clear") return { title: "清空访问密码", description: "清空该分享链接的访问密码后，任何持有链接的人都能查看该笔记。", action: "确认清空", busy: "正在清空…" };
  if (pending.kind === "delete") return { title: "删除分享链接", description: "删除后该分享链接将立即失效。", action: "确认删除", busy: "正在删除…" };
  return {
    title: "批量删除",
    description: pending.ids.length === 1 ? "删除后该分享链接将立即失效。" : `将删除选中的 ${pending.ids.length} 条分享链接，删除后立即失效。`,
    action: "确认删除",
    busy: "正在删除…",
  };
}

export function AdminNoteShareDialog({ noteId, noteLabel, onClose, onCountChange, onReturnFocus }: {
  noteId: number; noteLabel: string; onClose: () => void;
  onCountChange: (noteId: number, count: number) => void; onReturnFocus?: () => void;
}) {
  const [shares, setShares] = useState<NoteLinkSummary[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<number | "batch" | null>(null);
  const [message, setMessage] = useState("");
  const [picking, setPicking] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [pending, setPending] = useState<ShareConfirm | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api<NoteLinkSummary[]>(`admin/notes/${noteId}/shares`, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setShares(result);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "分享链接加载失败，请重试。");
    });
    return () => controller.abort();
  }, [noteId]);

  useEffect(() => {
    if (shares) onCountChange(noteId, shares.length);
  }, [shares, noteId, onCountChange]);

  async function clearSharePassword(linkId: number) {
    if (busy) return;
    setBusy(linkId); setMessage(""); setError("");
    try {
      await api(`admin/notes/${noteId}/shares/${linkId}`, { method: "PATCH" });
      setShares((current) => current ? current.map((link) => link.id === linkId ? { ...link, hasPassword: false } : link) : current);
    } catch (err) { setError(err instanceof Error ? err.message : "操作失败，请重试。"); }
    finally { setBusy(null); }
  }

  async function deleteShare(linkId: number) {
    if (busy) return;
    setBusy(linkId); setMessage(""); setError("");
    try {
      await api(`admin/notes/${noteId}/shares/${linkId}`, { method: "DELETE" });
      setShares((current) => current ? current.filter((link) => link.id !== linkId) : current);
      setSelected((current) => {
        if (!current.has(linkId)) return current;
        const next = new Set(current);
        next.delete(linkId);
        return next;
      });
    } catch (err) { setError(err instanceof Error ? err.message : "删除失败，请重试。"); }
    finally { setBusy(null); }
  }

  function askBatch() {
    if (!shares || busy || selected.size === 0) return;
    const ids = shares.filter((link) => selected.has(link.id)).map((link) => link.id);
    if (ids.length) setPending({ kind: "batch", ids });
  }

  async function deleteSelected(ids: number[]) {
    if (busy || !ids.length) return;
    setBusy("batch"); setMessage(""); setError("");
    const removed = new Set<number>();
    let failed = 0;
    for (const linkId of ids) {
      try {
        await api(`admin/notes/${noteId}/shares/${linkId}`, { method: "DELETE" });
        removed.add(linkId);
      } catch { failed += 1; }
    }
    setShares((current) => current ? current.filter((link) => !removed.has(link.id)) : current);
    setSelected((current) => {
      const next = new Set(current);
      for (const id of removed) next.delete(id);
      return next;
    });
    if (failed > 0) setError(removed.size ? `已删除 ${removed.size} 条，${failed} 条删除失败，请重试。` : "删除失败，请重试。");
    setBusy(null);
  }

  async function runConfirm() {
    if (!pending || busy) return;
    const current = pending;
    if (current.kind === "clear") await clearSharePassword(current.linkId);
    else if (current.kind === "delete") await deleteShare(current.linkId);
    else await deleteSelected(current.ids);
    setPending(null);
  }

  function selectAll() {
    if (!shares?.length || busy) return;
    setPicking(true);
    setSelected((current) => shares.every((link) => current.has(link.id)) ? new Set() : new Set(shares.map((link) => link.id)));
  }

  function togglePicking() {
    if (busy) return;
    setSelected((current) => picking ? new Set() : current);
    setPicking((on) => !on);
  }

  function invertSelection() {
    if (!shares?.length || busy) return;
    setPicking(true);
    setSelected((current) => {
      const next = new Set<number>();
      for (const link of shares) if (!current.has(link.id)) next.add(link.id);
      return next;
    });
  }

  function toggleOne(linkId: number) {
    if (busy) return;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(linkId)) next.delete(linkId);
      else next.add(linkId);
      return next;
    });
  }

  function copyShare(token: string) {
    navigator.clipboard.writeText(`${window.location.origin}/share/${token}`).then(() => setMessage("链接已复制")).catch(() => {});
  }

  const allSelected = !!shares?.length && shares.every((link) => selected.has(link.id));
  const confirm = pending ? confirmCopy(pending) : null;
  const blocked = busy !== null || pending !== null;

  return <>
  <Dialog open onOpenChange={(open) => { if (!open && !blocked) onClose(); }}>
    <DialogContent className="notes-read-dialog admin-note-dialog admin-note-share-dialog" overlayClassName="admin-note-share-overlay" initialFocus="content" onCloseAutoFocus={(event) => {
      event.preventDefault();
      onReturnFocus?.();
    }} onEscapeKeyDown={(event) => { if (blocked) event.preventDefault(); }} onPointerDownOutside={(event) => { if (blocked) event.preventDefault(); }} onInteractOutside={(event) => { if (blocked) event.preventDefault(); }}>
      <DialogHeader title={`分享链接${shares !== null ? `（${shares.length}）` : ""}`} description={noteLabel} closeDisabled={blocked} />
      <div className="admin-note-body admin-note-share-body" role="region" aria-label="分享链接列表">
        {error && shares === null ? <div className="admin-list-error" role="alert"><span>{error}</span></div>
        : shares === null ? <p className="notes-state" role="status"><Loader2 size={17} className="spin" aria-hidden="true" />正在加载分享链接…</p>
        : shares.length === 0 ? <p className="notes-muted">暂无分享链接</p>
        : <ul className="share-links-list">
          {shares.map((link) => (
            <li key={link.id} className={cn("share-link-item", picking && "is-picking", picking && selected.has(link.id) && "is-selected")}>
              {picking && <label className="share-link-check">
                <input type="checkbox" checked={selected.has(link.id)} disabled={busy !== null} aria-label={`选择 /share/${link.token}`} onChange={() => toggleOne(link.id)} />
              </label>}
              <div className="share-link-main">
                <button type="button" className="share-link-copy" aria-label="复制链接" onClick={() => copyShare(link.token)} disabled={busy !== null}>
                  <Copy size={13} aria-hidden="true" />
                </button>
                {`/share/${link.token}`}
                <a className="share-link-arrow" href={`/share/${link.token}`} target="_blank" rel="noopener noreferrer" aria-label={`在新标签页打开 /share/${link.token}`}>
                  <ArrowRight size={12} aria-hidden="true" />
                </a>
              </div>
              <div className="share-link-meta">
                <span>{shareExpiryLabel(link.expiresAt)}</span>
                <span className="share-link-status">{link.hasPassword ? "已设置访问密码" : "无访问密码"}</span>
              </div>
              <div className="share-link-actions">
                {link.hasPassword && <Button type="button" size="sm" variant="secondary" disabled={busy !== null} onClick={() => setPending({ kind: "clear", linkId: link.id })}>{busy === link.id ? <Loader2 size={13} className="spin" aria-hidden="true" /> : "清空密码"}</Button>}
                <Button type="button" size="sm" variant="destructive" disabled={busy !== null} onClick={() => setPending({ kind: "delete", linkId: link.id })}>{busy === link.id ? <Loader2 size={13} className="spin" aria-hidden="true" /> : "删除"}</Button>
              </div>
              <AdminNoteShareVisitors noteId={noteId} link={link} />
            </li>
          ))}
        </ul>
        }
        {error && shares !== null && <div className="admin-list-error" role="alert"><span>{error}</span></div>}
        {message && <p role="status" className="share-message">{message}</p>}
      </div>
      {shares && shares.length > 0 && <div className="dialog-actions admin-note-share-actions">
        <div className="admin-note-share-select">
          <button type="button" className={cn("admin-note-share-select-btn", allSelected && "is-active")} aria-pressed={allSelected} disabled={busy !== null} onClick={selectAll}>全选</button>
          <button type="button" className={cn("admin-note-share-select-btn", picking && "is-active")} aria-pressed={picking} disabled={busy !== null} onClick={togglePicking}>多选</button>
          <button type="button" className="admin-note-share-select-btn" disabled={busy !== null} onClick={invertSelection}>反选</button>
        </div>
        {selected.size > 0 && <Button type="button" size="sm" variant="destructive" className="admin-note-share-batch" disabled={busy !== null} onClick={askBatch}>{busy === "batch" && <Loader2 size={13} className="spin" aria-hidden="true" />}批量删除</Button>}
      </div>}
    </DialogContent>
  </Dialog>
  {confirm && <Dialog open onOpenChange={(open) => { if (!open && busy === null) setPending(null); }}>
    <DialogContent role="alertdialog" className="admin-note-share-confirm" overlayClassName="admin-note-share-confirm-overlay" aria-busy={busy !== null} onEscapeKeyDown={(event) => { if (busy !== null) event.preventDefault(); }} onInteractOutside={(event) => { if (busy !== null) event.preventDefault(); }} onCloseAutoFocus={(event) => { event.preventDefault(); }}>
      <DialogHeader title={confirm.title} description={confirm.description} closeDisabled={busy !== null} />
      <div className="dialog-actions">
        <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => setPending(null)}>取消</Button>
        <Button type="button" variant="destructive" disabled={busy !== null} onClick={() => { void runConfirm(); }}>{busy !== null && <Loader2 size={15} className="spin" aria-hidden="true" />}{busy !== null ? confirm.busy : confirm.action}</Button>
      </div>
    </DialogContent>
  </Dialog>}
  </>;
}
