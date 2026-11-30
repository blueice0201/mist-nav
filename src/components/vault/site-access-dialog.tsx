"use client";

import { useRef, useState, type FormEvent } from "react";
import { Loader2, LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SITE_ACCESS_PASSWORD_MAX_LENGTH } from "@/lib/sites";

export function SiteAccessDialog({ siteName, mode = "visit", onClose, onSubmit }: {
  siteName: string; mode?: "visit" | "detail"; onClose: () => void; onSubmit: (password: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const passwordField = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try { await onSubmit(passwordField.current?.value ?? ""); }
    catch (err) { setError(err instanceof Error ? err.message : "访问密码不正确"); }
    finally { setBusy(false); }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="note-password-dialog dialog-fixed-header" onOpenAutoFocus={(event) => { event.preventDefault(); passwordField.current?.focus(); }}>
      <DialogHeader title="验证访问密码" description={mode === "detail" ? `查看「${siteName}」详情前需要先验证访问密码。` : `打开「${siteName}」前需要先验证访问密码。`} icon={<LockKeyhole size={19} aria-hidden="true" />} closeDisabled={busy} />
      <div className="dialog-scroll-body">
        <form className="form-stack" onSubmit={submit}>
          <label className="field">访问密码
            <Input ref={passwordField} type="password" name="accessPassword" autoComplete="off" required maxLength={SITE_ACCESS_PASSWORD_MAX_LENGTH} readOnly={busy} onChange={() => setError("")} />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
            <Button type="submit" disabled={busy}>{busy && <Loader2 size={15} className="spin" aria-hidden="true" />}{busy ? "正在验证…" : mode === "detail" ? "验证并查看" : "验证并打开"}</Button>
          </div>
        </form>
      </div>
    </DialogContent>
  </Dialog>;
}
