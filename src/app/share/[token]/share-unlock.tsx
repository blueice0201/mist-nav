"use client";

import { useRef, useState, type FormEvent } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NOTE_PASSWORD_MAX_LENGTH } from "@/lib/notes";
import { api } from "@/lib/utils";

export function ShareUnlock({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const password = field.current?.value ?? "";
    if (!password) { setError("请输入访问密码"); return; }
    setBusy(true); setError("");
    try {
      await api(`share/${token}/verify`, { method: "POST", body: JSON.stringify({ password }) });
      window.location.replace(window.location.pathname);
    } catch (err) {
      setError(err instanceof Error ? err.message : "访问密码不正确");
      setBusy(false);
      field.current?.focus();
    }
  }

  return <form className="share-unlock" onSubmit={submit} aria-busy={busy}>
    <div className="share-unlock-heading"><KeyRound size={18} aria-hidden="true" /><span>该分享设置了访问密码</span></div>
    <label className="field">访问密码
      <Input ref={field} type="password" name="password" autoComplete="off" required maxLength={NOTE_PASSWORD_MAX_LENGTH} disabled={busy} placeholder="请输入访问密码" />
    </label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <Button type="submit" disabled={busy}>{busy && <Loader2 size={15} className="spin" aria-hidden="true" />}{busy ? "正在验证…" : "查看分享"}</Button>
  </form>;
}
