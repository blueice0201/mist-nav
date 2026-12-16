"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Archive, ArchiveRestore, KeyRound, Loader2, LockKeyhole, LockKeyholeOpen, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AdminNoteShareDialog } from "./admin-note-share-dialog";
import { NoteAttachmentList } from "@/components/vault/note-attachments";
import { NoteMarkdown } from "@/components/vault/note-content";
import type { AdminNote, AdminNoteAccessInput, AdminNoteDetail } from "@/lib/admin";
import { NOTE_PASSWORD_MAX_LENGTH, noteBodyPresent, type NoteLinkSummary } from "@/lib/notes";
import { api } from "@/lib/utils";

type NoteAction = AdminNoteAccessInput["action"] | "delete";
const actionTitles = { change: "修改密码", remove: "移除密码", delete: "永久删除笔记" } satisfies Record<NoteAction, string>;
const submitLabels = { change: "保存新密码", remove: "确认移除", delete: "确认永久删除" } satisfies Record<NoteAction, string>;

export function AdminNoteDialog({ note, trigger, onClose, onSaved, onNoteChanged, onReturnFocus }: {
  note: AdminNote; trigger: HTMLButtonElement; onClose: () => void; onSaved: (detail: AdminNoteDetail) => void;
  onNoteChanged: (message: string) => void; onReturnFocus: () => void;
}) {
  const [detail, setDetail] = useState<AdminNoteDetail | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [action, setAction] = useState<NoteAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [message, setMessage] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareCount, setShareCount] = useState<number | null>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const shareTrigger = useRef<HTMLButtonElement>(null);
  const bodySection = useRef<HTMLElement>(null);
  const returnFocus = useRef<NoteAction | null>(null);
  const returnToShare = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    api<AdminNoteDetail>(`admin/notes/${note.id}`, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setDetail(result);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "笔记加载失败，请重试。");
    });
    return () => controller.abort();
  }, [note.id, retry]);

  useEffect(() => {
    const controller = new AbortController();
    api<NoteLinkSummary[]>(`admin/notes/${note.id}/shares`, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setShareCount(result.length);
    }).catch(() => {
      if (!controller.signal.aborted) setShareCount(null);
    });
    return () => controller.abort();
  }, [note.id]);

  useEffect(() => {
    if (action) {
      (action === "change" ? passwordField.current : cancelButton.current)?.focus();
    } else if (returnFocus.current) {
      const buttons = { change: changeButton.current, remove: removeButton.current, delete: deleteButton.current };
      const button = buttons[returnFocus.current];
      (button ?? bodySection.current)?.focus();
      returnFocus.current = null;
    }
  }, [action]);

  function openAction(next: NoteAction) {
    returnFocus.current = next;
    setActionError(""); setMessage(""); setAction(next);
  }

  async function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !action) return;
    setBusy(true); setActionError("");
    try {
      if (action === "delete") {
        await api(`admin/notes/${note.id}`, { method: "DELETE" });
        onNoteChanged("笔记已永久删除");
        return;
      }
      const input: AdminNoteAccessInput = action === "change"
        ? { action, accessPassword: passwordField.current?.value ?? "" }
        : { action };
      const updated = await api<AdminNoteDetail>(`admin/notes/${note.id}/access`, { method: "PATCH", body: JSON.stringify(input) });
      setDetail(updated);
      onSaved(updated);
      setMessage(action === "change" ? "已修改访问密码" : "已移除访问密码");
      setAction(null);
    } catch (err) { setActionError(err instanceof Error ? err.message : `${actionTitles[action]}失败，请重试。`); }
    finally { setBusy(false); }
  }

  async function toggleArchive() {
    if (busy || !detail) return;
    const archived = detail.archivedAt === null;
    setBusy(true); setActionError(""); setMessage("");
    try {
      await api(`admin/notes/${note.id}/archive`, { method: "PATCH", body: JSON.stringify({ archived }) });
      onNoteChanged(archived ? "笔记已归档" : "笔记已恢复");
    } catch (err) { setActionError(err instanceof Error ? err.message : "归档状态更新失败，请重试。"); }
    finally { setBusy(false); }
  }

  const noteIdLabel = `笔记 #${note.id}`;
  const noteTitle = (detail?.title ?? note.title).trim() || noteIdLabel;
  const ownerLabel = `所属用户：${detail?.ownerUsername ?? note.ownerUsername}`;

  return <>
  {!shareOpen && <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent role={action === "delete" ? "alertdialog" : "dialog"} className="notes-read-dialog admin-note-dialog" initialFocus="content" onOpenAutoFocus={(event) => {
      if (!returnToShare.current) return;
      returnToShare.current = false;
      event.preventDefault();
      shareTrigger.current?.focus();
    }} onCloseAutoFocus={(event) => {
      event.preventDefault();
      if (trigger.isConnected) trigger.focus();
      else onReturnFocus();
    }} onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }} onPointerDownOutside={(event) => { if (busy) event.preventDefault(); }} onInteractOutside={(event) => { if (busy) event.preventDefault(); }}>
      <DialogHeader title={action ? actionTitles[action] : noteIdLabel}
        description={action === "delete" ? `「${noteTitle}」 · ${ownerLabel}` : action ? `${noteIdLabel} · ${ownerLabel}` : ownerLabel} closeDisabled={busy}
        action={action ? null : <span className="admin-note-share-entry">
          <button ref={shareTrigger} type="button" className="admin-note-share-link" disabled={busy} aria-label={shareCount === null ? "查看分享链接" : `查看分享链接，共 ${shareCount} 条`} onClick={() => { returnToShare.current = true; setShareOpen(true); }}>查看分享链接</button>
          {shareCount !== null && <span className="admin-note-share-count" aria-hidden="true">（{shareCount}）</span>}
        </span>} />
      {action ? <form className="form-stack admin-note-body admin-note-access-form" onSubmit={submitAction} aria-busy={busy}>
        {action === "change" ? <label className="field">新访问密码
          <Input ref={passwordField} type="password" name="accessPassword" autoComplete="new-password" required maxLength={NOTE_PASSWORD_MAX_LENGTH} disabled={busy} />
          <span className="field-help">保存后，所属用户需要用新密码解锁。锁定提示不变。</span>
        </label> : action === "delete" ? <p>正文和附件将永久删除，已有分享链接会失效。此操作无法撤销。</p>
          : <p>移除后，所属用户查看这篇笔记时不再需要输入访问密码。正文和附件不会被删除。</p>}
        {actionError && <p className="form-error" role="alert">{actionError}</p>}
        <div className="dialog-actions">
          <Button ref={cancelButton} type="button" variant="ghost" disabled={busy} onClick={() => setAction(null)}>取消</Button>
          <Button type="submit" variant={action === "change" ? "default" : "destructive"} disabled={busy}>
            {busy && <Loader2 size={15} className="spin" aria-hidden="true" />}
            {busy ? (action === "delete" ? "正在删除…" : "正在保存…") : submitLabels[action]}
          </Button>
        </div>
      </form> : detail ? <>
        <section ref={bodySection} className="admin-note-body" aria-label="正文" tabIndex={0}>
          <h3>正文</h3>
          {noteBodyPresent(detail.body) ? <NoteMarkdown body={detail.body} /> : <p className="notes-muted">无正文</p>}
        </section>
        <section className="admin-note-files" aria-label="附件">
          <h3>附件（{detail.attachments.length}）</h3>
          {detail.attachments.length > 0 ? <NoteAttachmentList files={detail.attachments} href={(id) => `/api/admin/notes/${detail.id}/attachments/${id}`} /> : <p className="notes-muted">无附件</p>}
        </section>
        <div className="admin-note-access">
          <div className="admin-note-access-state">
            {detail.locked ? <LockKeyhole size={15} aria-hidden="true" /> : <LockKeyholeOpen size={15} aria-hidden="true" />}
            <span>{detail.locked ? "已设置访问密码" : "未设置访问密码"}</span>
          </div>
          {detail.locked && <div className="admin-note-access-actions">
            <Button ref={changeButton} type="button" variant="secondary" size="sm" disabled={busy} onClick={() => openAction("change")}><KeyRound size={14} aria-hidden="true" />修改密码</Button>
            <Button ref={removeButton} type="button" variant="ghost" size="sm" disabled={busy} onClick={() => openAction("remove")}>移除密码</Button>
          </div>}
          {message && <p role="status" className="admin-note-access-message">{message}</p>}
        </div>
        <div className="admin-note-access">
          <span className="admin-note-access-state">{detail.archivedAt === null ? "未归档" : "已归档"}</span>
          <div className="admin-note-access-actions">
            <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void toggleArchive()}>
              {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : detail.archivedAt === null ? <Archive size={14} aria-hidden="true" /> : <ArchiveRestore size={14} aria-hidden="true" />}
              {detail.archivedAt === null ? "归档" : "恢复"}
            </Button>
            <Button ref={deleteButton} type="button" variant="destructive" size="sm" disabled={busy} onClick={() => openAction("delete")}>
              <Trash2 size={14} aria-hidden="true" />永久删除
            </Button>
          </div>
          {actionError && <p className="form-error basis-full" role="alert">{actionError}</p>}
        </div>
      </> : <div className="admin-note-body admin-note-body-status">
        {error ? <div className="admin-list-error" role="alert">
          <span>{error}</span><Button variant="secondary" size="sm" onClick={() => { setError(""); setRetry((value) => value + 1); }}>重试</Button>
        </div> : <p className="notes-state" role="status"><Loader2 size={17} className="spin" aria-hidden="true" />正在加载笔记…</p>}
      </div>}
    </DialogContent>
  </Dialog>}
  {shareOpen && <AdminNoteShareDialog
    noteId={note.id}
    noteLabel={`笔记 #${note.id} · 所属用户：${detail?.ownerUsername ?? note.ownerUsername}`}
    onCountChange={setShareCount}
    onClose={() => setShareOpen(false)}
  />}
  </>;
}
