"use client";

import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { adminStorageQuotaInput, type AdminUser } from "@/lib/admin";
import { DEFAULT_STORAGE_QUOTA_MB, MAX_STORAGE_QUOTA_MB, formatStorageUsage } from "@/lib/storage-quota";
import { api } from "@/lib/utils";

export function AdminStorageQuotaDialog({ user, onClose, onSaved }: { user: AdminUser; onClose: () => void; onSaved: (quotaMb: number) => Promise<void> }) {
  const [quota, setQuota] = useState(String(user.storageQuotaMb));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    const parsed = adminStorageQuotaInput.safeParse({ storageQuotaMb: quota === "" ? undefined : Number(quota) });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    setBusy(true); setError("");
    try { await api(`admin/users/${user.id}/storage-quota`, { method: "PUT", body: JSON.stringify(parsed.data) }); }
    catch (err) { setError(err instanceof Error ? err.message : "空间容量更新失败，请重试。"); setBusy(false); return; }
    onClose(); await onSaved(parsed.data.storageQuotaMb);
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}><DialogContent>
    <DialogHeader title="调整空间容量" description={`${user.username} · 当前已用 ${formatStorageUsage(user.storageUsedBytes)}`} />
    <form className="form-stack" aria-busy={busy} onSubmit={submit}>
      <label className="field">空间容量（MB）<Input type="number" name="storageQuotaMb" min={0} max={MAX_STORAGE_QUOTA_MB} step={1} required disabled={busy} value={quota} onChange={(event) => { setQuota(event.target.value); setError(""); }} />
        <span className="field-help">默认 {DEFAULT_STORAGE_QUOTA_MB} MB。当前仅计入云端备忘录。调低容量不会删除已有内容，超出容量时不能增加用量。</span>
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>取消</Button><Button type="submit" disabled={busy}>{busy && <Loader2 size={15} className="spin" />}{busy ? "正在保存…" : "保存容量"}</Button></div>
    </form>
  </DialogContent></Dialog>;
}
