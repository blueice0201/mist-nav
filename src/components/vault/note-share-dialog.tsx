"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Copy, Eye, EyeOff, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { NoteLinkSummary } from "@/lib/notes";
import { api } from "@/lib/utils";
import { NoteShareLinksDialog } from "./note-share-links-dialog";

const QUICK_DAYS = [1, 3, 7, 10, 15, 30] as const;

function nowHour() {
  const d = new Date(Date.now() + 3600000);
  return d.getHours();
}

function startOfDay(d: Date) {
  const s = new Date(d);
  s.setHours(0, 0, 0, 0);
  return s;
}

function quickExpiryMs(days: number) {
  const base = startOfDay(new Date());
  return base.getTime() + nowHour() * 3600000 + days * 86400000;
}

function targetDate(days: number) {
  const d = new Date(startOfDay(new Date()).getTime() + days * 86400000);
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
}

function dateExpiryMs(year: number, month: number, day: number) {
  return new Date(year, month - 1, day, nowHour(), 0, 0).getTime();
}

function monthDays(year: number, month: number) {
  const first = new Date(year, month - 1, 1);
  const daysInMonth = new Date(year, month, 0).getDate();
  const startWday = (first.getDay() + 6) % 7;
  const rows: number[][] = [];
  let row: number[] = [];
  for (let i = 0; i < startWday; i += 1) row.push(0);
  for (let d = 1; d <= daysInMonth; d += 1) {
    row.push(d);
    if (row.length === 7) { rows.push(row); row = []; }
  }
  if (row.length) { while (row.length < 7) row.push(0); rows.push(row); }
  return { rows };
}

function shareBase() {
  return typeof window !== "undefined" ? window.location.origin : "";
}

function cn(...classes: (string | number | boolean | undefined | null)[]) {
  return classes.filter(Boolean).join(" ");
}

type ExpiryMode = "quick" | "date";

export function NoteShareDialog({ noteId, open, onClose }: { noteId: number; open: boolean; onClose: () => void }) {
  const initial = useMemo(() => {
    const n = new Date();
    return { year: n.getFullYear(), month: n.getMonth() + 1 };
  }, []);
  const [creating, setCreating] = useState(false);
  const [expireOn, setExpireOn] = useState(false);
  const [mode, setMode] = useState<ExpiryMode>("quick");
  const [quickDays, setQuickDays] = useState<number | null>(7);
  const [viewYear, setViewYear] = useState(initial.year);
  const [viewMonth, setViewMonth] = useState(initial.month);
  const [pickedYear, setPickedYear] = useState<number>();
  const [pickedMonth, setPickedMonth] = useState<number>();
  const [pickedDay, setPickedDay] = useState<number>();
  const [created, setCreated] = useState<NoteLinkSummary | null>(null);
  const [sharePassword, setSharePassword] = useState("");
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [qr, setQr] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [shareCount, setShareCount] = useState<number | null>(null);
  const [linksOpen, setLinksOpen] = useState(false);
  const linksTrigger = useRef<HTMLButtonElement>(null);
  const countFromList = useRef(false);
  const returnToLinks = useRef(false);

  const base = shareBase();
  const target = useMemo(() => {
    if (!created) return "";
    return `${base}/share/${created.token}`;
  }, [base, created]);

  useEffect(() => {
    countFromList.current = false;
    const controller = new AbortController();
    api<NoteLinkSummary[]>(`notes/${noteId}/shares`, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted && !countFromList.current) setShareCount(result.length);
    }).catch(() => {
      if (!controller.signal.aborted && !countFromList.current) setShareCount(0);
    });
    return () => controller.abort();
  }, [noteId]);

  function handleShareCount(count: number) {
    countFromList.current = true;
    setShareCount(count);
  }

  useEffect(() => {
    if (!created) return;
    let active = true;
    import("qrcode")
      .then(({ default: QRCode }) => QRCode.toDataURL(target, { margin: 1, width: 240, errorCorrectionLevel: "M", color: { dark: "#111827", light: "#00000000" } }))
      .then((dataUrl) => { if (active) setQr(dataUrl); })
      .catch(() => {});
    return () => { active = false; };
  }, [created, target]);

  const expireMs = useMemo(() => {
    if (!expireOn) return null;
    if (mode === "quick" && quickDays != null) return quickExpiryMs(quickDays);
    if (mode === "date" && pickedYear != null && pickedMonth != null && pickedDay != null)
      return dateExpiryMs(pickedYear, pickedMonth, pickedDay);
    return null;
  }, [expireOn, mode, quickDays, pickedYear, pickedMonth, pickedDay]);

  const { rows } = monthDays(viewYear, viewMonth);
  const selectedExpiryMs = useMemo(() => {
    if (!expireOn) return null;
    if (mode === "quick" && quickDays !== null) return quickExpiryMs(quickDays);
    if (mode === "date" && pickedYear != null && pickedMonth != null && pickedDay != null)
      return dateExpiryMs(pickedYear, pickedMonth, pickedDay);
    return null;
  }, [expireOn, mode, quickDays, pickedYear, pickedMonth, pickedDay]);
  const expiryLabel = selectedExpiryMs === null ? null : new Date(selectedExpiryMs).toLocaleString("sv-SE", { hour12: false }).replace("T", " ");
  const today = new Date();
  const todayY = today.getFullYear();
  const todayM = today.getMonth() + 1;
  const todayD = today.getDate();

  async function createLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    setCreating(true); setError("");
    try {
      const link = await api<NoteLinkSummary>(`notes/${noteId}/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expiresAt: expireMs, accessPassword: password || null }),
      });
      setCreated(link);
      setSharePassword(password);
      setPassword("");
      setExpireOn(false); setMode("quick"); setQuickDays(7);
      setViewYear(initial.year); setViewMonth(initial.month);
      setPickedYear(undefined); setPickedMonth(undefined); setPickedDay(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建分享链接失败，请重试。");
    } finally { setCreating(false); }
  }

  function copyText(text: string) {
    navigator.clipboard.writeText(text).catch(() => {});
  }

  function pickMonth(delta: number) {
    let y = viewYear;
    let m = viewMonth + delta;
    if (m < 1) { m = 12; y -= 1; }
    else if (m > 12) { m = 1; y += 1; }
    setViewYear(y); setViewMonth(m);
  }

  function selectQuick(days: number) {
    setMode("quick"); setQuickDays(days);
    const t = targetDate(days);
    setPickedYear(t.year); setPickedMonth(t.month); setPickedDay(t.day);
    setViewYear(t.year); setViewMonth(t.month);
  }

  function selectDate(day: number) {
    setMode("date"); setQuickDays(null);
    setPickedYear(viewYear); setPickedMonth(viewMonth); setPickedDay(day);
  }

  function toggleExpire() {
    const next = !expireOn;
    setExpireOn(next);
    if (next) selectQuick(7);
  }

  return <>
    {!linksOpen && <Dialog open={open && !created} onOpenChange={onClose}>
      <DialogContent className="notes-read-dialog admin-note-dialog share-dialog" initialFocus="content" onOpenAutoFocus={(event) => {
        if (!returnToLinks.current) return;
        returnToLinks.current = false;
        if (!linksTrigger.current) return;
        event.preventDefault();
        linksTrigger.current.focus();
      }} onCloseAutoFocus={(event) => { event.preventDefault(); }}>
        <DialogHeader title="分享笔记" closeDisabled={creating} action={shareCount ? <span className="admin-note-share-entry">
          <button ref={linksTrigger} type="button" className="admin-note-share-link" disabled={creating} onClick={() => { returnToLinks.current = true; setLinksOpen(true); }}>查看链接</button>
        </span> : undefined} />
        <div className="share-create-body">
          <form className="form-stack share-create-form" onSubmit={createLink}>
            <div className="share-expire-block">
              <div className="share-expire-toggle-row">
                <div className="share-expire-toggle-left">
                  <span className="share-expire-toggle-label">设置过期时间</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={expireOn}
                    aria-label={expireOn ? "关闭过期时间" : "开启过期时间"}
                    className={cn("share-expire-toggle-switch", expireOn && "is-on")}
                    onClick={toggleExpire}
                    style={{
                      background: expireOn ? "var(--accent, #2f6fed)" : "#e2e8ef",
                      border: "none",
                    }}
                  >
                    <span className="share-expire-toggle-thumb" style={{ background: "#fff", boxShadow: "0 1px 2px rgba(15,23,42,0.3)" }} />
                  </button>
                </div>
                <div className={cn("share-expire-inline", expireOn && "is-open")} aria-hidden={!expireOn}>
                  <div className="share-expire-inline-clip">
                    <span className="share-expire-value" aria-live="polite">{expiryLabel}</span>
                  </div>
                </div>
              </div>
              <div className={cn("share-expire-collapse", expireOn && "is-open")} aria-hidden={!expireOn}>
                <div className="share-expire-collapse-clip">
                  <div className="share-expire-calendar-panel">
                  <div className="share-expire-cal-head">
                    <button type="button" aria-label="上个月" tabIndex={expireOn ? 0 : -1} onClick={() => pickMonth(-1)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg></button>
                    <span className="share-expire-cal-month">{viewYear}年{viewMonth}月</span>
                    <button type="button" aria-label="下个月" tabIndex={expireOn ? 0 : -1} onClick={() => pickMonth(1)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg></button>
                  </div>
                  <div className="share-expire-cal-week">{["一", "二", "三", "四", "五", "六", "日"].map((w) => <span key={w}>{w}</span>)}</div>
                  <div className="share-expire-cal-grid">
                    {rows.map((row, ri) => row.map((day, ci) => {
                      if (day === 0) return <div key={`empty-${ri}-${ci}`} className="share-expire-cal-day-empty" />;
                      const isToday = viewYear === todayY && viewMonth === todayM && day === todayD;
                      const isSelected = pickedYear === viewYear && pickedMonth === viewMonth && pickedDay === day;
                      return <button key={`day-${ri}-${ci}`} type="button" tabIndex={expireOn ? 0 : -1} className={cn("share-expire-cal-day", isToday && "is-today", isSelected && "is-selected")} onClick={() => selectDate(day)}><span className="share-expire-cal-day-label">{day}</span></button>;
                    }))}
                  </div>
                  </div>
                  <div className="share-expire-quick-chips">
                    <span className="share-expire-quick-label">快捷：</span>
                    {QUICK_DAYS.map((days) => (
                      <button key={days} type="button" tabIndex={expireOn ? 0 : -1} className={cn("share-expire-quick-chip", mode === "quick" && quickDays === days && "is-active")} onClick={() => selectQuick(days)}>{days}天</button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

          <label className="field">访问密码（可选）
            <Input type="password" name="accessPassword" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="留空则不设置密码" autoComplete="new-password" disabled={creating} maxLength={256} />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <Button type="button" variant="ghost" disabled={creating} onClick={onClose}>关闭</Button>
            <Button type="submit" disabled={creating}>{creating && <Loader2 size={15} className="spin" aria-hidden="true" />}分享</Button>
          </div>
        </form>
      </div>
    </DialogContent>
  </Dialog>}

  {created && <Dialog open onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
    <DialogContent className="notes-read-dialog admin-note-dialog share-dialog share-success-dialog" initialFocus="content" onCloseAutoFocus={(event) => { event.preventDefault(); }} onInteractOutside={(event) => { event.preventDefault(); }}>
      <DialogHeader title="分享成功" closeDisabled={false} />
      <div className="share-success-body">
        <div className="share-success-qr">
          {qr ? <div className="share-success-qr-image" role="img" aria-label="分享二维码" style={{ backgroundImage: `url(${qr})` }} /> : <span className="share-success-qr-loading">生成二维码…</span>}
        </div>
        <div className="share-success-link-row">
          <span className="share-success-link-label">分享链接</span>
          <input className="share-success-link-input" type="text" readOnly value={target} aria-label="分享链接" />
          <button type="button" className="share-success-copy" aria-label="复制链接" onClick={() => { copyText(target); }}>
            <Copy size={14} aria-hidden="true" />
          </button>
        </div>
        {sharePassword && (
          <div className="share-success-password-row">
            <span className="share-success-link-label">访问密码</span>
            <span className="share-success-password-text">{showPassword ? sharePassword : "*".repeat(sharePassword.length)}</span>
            <button type="button" className="share-success-copy" aria-label={showPassword ? "隐藏密码" : "显示密码"} title={showPassword ? "隐藏密码" : "显示密码"} onClick={() => setShowPassword((v) => !v)}>
              {showPassword ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            </button>
            <button type="button" className="share-success-copy" aria-label="复制访问密码" title="复制访问密码" onClick={() => { copyText(sharePassword); }}>
              <Copy size={14} aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="dialog-actions">
          <Button type="button" variant="ghost" onClick={onClose}>关闭</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>}
  {linksOpen && !created && <NoteShareLinksDialog noteId={noteId} trigger={linksTrigger.current} onCountChange={handleShareCount} onClose={() => setLinksOpen(false)} />}
</>;
}