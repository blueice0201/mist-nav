"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { KeyRound, Loader2, LockKeyhole, LockKeyholeOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AdminNoteShareDialog } from "./admin-note-share-dialog";
import { NoteAttachmentList } from "@/components/vault/note-attachments";
import { NoteMarkdown } from "@/components/vault/note-content";
import type { AdminNote, AdminNoteAccessInput, AdminNoteDetail } from "@/lib/admin";
import { NOTE_PASSWORD_MAX_LENGTH, noteBodyPresent, type NoteLinkSummary } from "@/lib/notes";
import { api } from "@/lib/utils";

type AccessAction = AdminNoteAccessInput["action"];

export function AdminNoteDialog({ note, trigger, onClose, onSaved }: {
  note: AdminNote; trigger: HTMLButtonElement; onClose: () => void; onSaved: (detail: AdminNoteDetail) => void;
}) {
  const [detail, setDetail] = useState<AdminNoteDetail | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [action, setAction] = useState<AccessAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [message, setMessage] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareCount, setShareCount] = useState<number | null>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const shareTrigger = useRef<HTMLButtonElement>(null);
  const bodySection = useRef<HTMLElement>(null);
  const returnFocus = useRef<AccessAction | null>(null);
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
      const button = returnFocus.current === "change" ? changeButton.current : removeButton.current;
      (button ?? bodySection.current)?.focus();
      returnFocus.current = null;
    }
  }, [action]);

  function openAction(next: AccessAction) {
    returnFocus.current = next;
    setActionError(""); setMessage(""); setAction(next);
  }

  async function submitAccess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !action) return;
    const input: AdminNoteAccessInput = action === "change"
      ? { action, accessPassword: passwordField.current?.value ?? "" }
      : { action };
    setBusy(true); setActionError("");
    try {
      const updated = await api<AdminNoteDetail>(`admin/notes/${note.id}/access`, { method: "PATCH", body: JSON.stringify(input) });
      setDetail(updated);
      onSaved(updated);
      setMessage(action === "change" ? "已修改访问密码" : "已移除访问密码");
      setAction(null);
    } catch (err) { setActionError(err instanceof Error ? err.message : "密码设置更新失败，请重试。"); }
    finally { setBusy(false); }
  }

  return <>
  {!shareOpen && <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="notes-read-dialog admin-note-dialog" initialFocus="content" onOpenAutoFocus={(event) => {
      if (!returnToShare.current) return;
      returnToShare.current = false;
      event.preventDefault();
      shareTrigger.current?.focus();
    }} onCloseAutoFocus={(event) => {
      if (trigger.isConnected) { event.preventDefault(); trigger.focus(); }
    }} onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }} onPointerDownOutside={(event) => { if (busy) event.preventDefault(); }} onInteractOutside={(event) => { if (busy) event.preventDefault(); }}>
      <DialogHeader title={action === "change" ? "修改密码" : action === "remove" ? "移除密码" : `笔记 #${note.id}`}
        description={`${action ? `笔记 #${note.id} · ` : ""}所属用户：${detail?.ownerUsername ?? note.ownerUsername}`} closeDisabled={busy}
        action={action ? null : <span className="admin-note-share-entry">
          <button ref={shareTrigger} type="button" className="admin-note-share-link" aria-label={shareCount === null ? "查看分享链接" : `查看分享链接，共 ${shareCount} 条`} onClick={() => { returnToShare.current = true; setShareOpen(true); }}>查看分享链接</button>
          {shareCount !== null && <span className="admin-note-share-count" aria-hidden="true">（{shareCount}）</span>}
        </span>} />
      {action ? <form className="form-stack admin-note-body admin-note-access-form" onSubmit={submitAccess} aria-busy={busy}>
        {action === "change" ? <label className="field">新访问密码
          <Input ref={passwordField} type="password" name="accessPassword" autoComplete="new-password" required maxLength={NOTE_PASSWORD_MAX_LENGTH} disabled={busy} />
          <span className="field-help">保存后，所属用户需要用新密码解锁。锁定提示不变。</span>
        </label> : <p>移除后，所属用户查看这篇笔记时不再需要输入访问密码。正文和附件不会被删除。</p>}
        {actionError && <p className="form-error" role="alert">{actionError}</p>}
        <div className="dialog-actions">
          <Button ref={cancelButton} type="button" variant="ghost" disabled={busy} onClick={() => setAction(null)}>取消</Button>
          <Button type="submit" variant={action === "remove" ? "destructive" : "default"} disabled={busy}>
            {busy && <Loader2 size={15} className="spin" aria-hidden="true" />}
            {busy ? "正在保存…" : action === "change" ? "保存新密码" : "确认移除"}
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
            <Button ref={changeButton} type="button" variant="secondary" size="sm" onClick={() => openAction("change")}><KeyRound size={14} aria-hidden="true" />修改密码</Button>
            <Button ref={removeButton} type="button" variant="ghost" size="sm" onClick={() => openAction("remove")}>移除密码</Button>
          </div>}
          {message && <p role="status" className="admin-note-access-message">{message}</p>}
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
    trigger={shareTrigger.current}
    onCountChange={setShareCount}
    onClose={() => setShareOpen(false)}
  />}
  </>;
}
