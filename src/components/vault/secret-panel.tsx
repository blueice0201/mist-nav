"use client";
import { useEffect, useState } from "react";
import { Copy, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/utils";
import type { Credential } from "@/lib/types";
import { copyText } from "@/lib/clipboard";

export function SecretPanel({ credential, revealPath }: { credential: Pick<Credential, "id" | "username" | "hasPassword">; revealPath?: string }) {
  const [password, setPassword] = useState<string | null>(null);
  const [loading, setLoading] = useState(false); const [error, setError] = useState("");
  useEffect(() => { const hide = () => { if (document.hidden) setPassword(null); }; document.addEventListener("visibilitychange", hide); return () => document.removeEventListener("visibilitychange", hide); }, []);
  useEffect(() => { if (password === null) return; const timer = setTimeout(() => setPassword(null), 30000); return () => clearTimeout(timer); }, [password]);
  async function showPassword(copy = false) {
    if (password !== null && !copy) { setPassword(null); return; }
    setLoading(true); setError("");
    try {
      const value = password ?? (await api<{ password: string }>(revealPath ?? `credentials/${credential.id}/reveal`, { method: "POST", body: JSON.stringify({ kind: "password" }) })).password;
      if (copy) await copyText(value, "密码"); else setPassword(value);
    } catch (err) { setError(err instanceof Error ? err.message : "获取失败"); } finally { setLoading(false); }
  }
  return <div className="secret-panel">
    <div className="secret-field"><span className="secret-label">登录账号</span><div className="secret-value"><span>{credential.username || "未填写账号"}</span><Button variant="ghost" size="icon" aria-label="复制账号" disabled={!credential.username} onClick={() => copyText(credential.username, "账号")}><Copy size={15} /></Button></div></div>
    {credential.hasPassword && <div className="secret-field"><span className="secret-label">密码</span><div className="secret-value"><span className={password === null ? "password-dots" : "password-revealed"}>{password ?? "••••••••••••"}</span><div className="secret-actions"><Button variant="ghost" size="icon" aria-label={password === null ? "显示密码" : "隐藏密码"} disabled={loading} onClick={() => showPassword()}>{password === null ? <Eye size={16} /> : <EyeOff size={16} />}</Button><Button variant="ghost" size="icon" aria-label="复制密码" disabled={loading} onClick={() => showPassword(true)}><Copy size={15} /></Button></div></div></div>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}

