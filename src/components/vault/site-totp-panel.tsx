"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Fingerprint, Loader2 } from "lucide-react";
import { api } from "@/lib/utils";
import type { Site, TotpCode } from "@/lib/types";
import { copyText } from "@/lib/clipboard";

export function SiteTotpPanel({ site }: { site: Site }) {
  const [code, setCode] = useState<TotpCode | null>(null);
  const [remaining, setRemaining] = useState(30);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const progressRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const hide = () => { if (document.hidden) setCode(null); };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);
  const refreshCode = useCallback(async () => {
    const value = await api<TotpCode>(`sites/${site.id}/totp`, { method: "POST" });
    if (document.hidden) return;
    setCode(value); setRemaining(Math.max(0, Math.ceil((value.expiresAt - Date.now()) / 1000)));
  }, [site.id]);
  useEffect(() => {
    if (!code) return;
    let frame = 0;
    let refreshing = false;
    const period = 30000;
    const tick = () => {
      const left = code.expiresAt - Date.now();
      const ratio = Math.max(0, Math.min(1, left / period));
      progressRef.current?.style.setProperty("--remaining", `${ratio * 100}%`);
      const seconds = Math.max(0, Math.ceil(left / 1000));
      setRemaining((current) => (current === seconds ? current : seconds));
      if (left <= 0 && !refreshing) {
        refreshing = true;
        refreshCode().catch(() => { setCode(null); setError("验证码刷新失败，请重新获取"); });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [code, refreshCode]);
  async function showTotp() {
    setLoading(true); setError("");
    try { await refreshCode(); } catch (err) { setError(err instanceof Error ? err.message : "获取失败"); }
    finally { setLoading(false); }
  }
  async function copyCode() {
    if (!code) return;
    if (await copyText(code.code, "验证码")) { setCopied(true); setTimeout(() => setCopied(false), 1600); }
  }
  return <section className="secret-panel">
    <div className="detail-section-heading"><h3><Fingerprint size={15} />验证器（TOTP）</h3></div>
    <div className={`totp-field${code ? " is-code" : ""}`}>
      {code ? <>
        <button type="button" className="totp-code-button" disabled={remaining <= 0} onClick={copyCode} aria-label="复制验证码"><span className="totp-code">{code.code.slice(0, 3)} <span>{code.code.slice(3)}</span></span></button>
        <div className="totp-meta">
          <button type="button" className="totp-copy" aria-label={copied ? "已复制验证码" : "复制验证码"} disabled={remaining <= 0} onClick={copyCode}>{copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}</button>
          <span className="totp-countdown-text" aria-hidden="true">{remaining}s</span>
        </div>
        <span ref={progressRef} className="totp-progress" data-tone={remaining <= 3 ? "danger" : remaining <= 10 ? "warn" : undefined} aria-hidden="true" />
      </> : <button type="button" className="totp-reveal" onClick={showTotp} disabled={loading}>{loading ? <Loader2 size={16} className="spin" /> : <Fingerprint size={18} aria-hidden="true" />}获取验证码</button>}
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
