/* eslint-disable @next/next/no-img-element */
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ImagePlus, Loader2, LockKeyhole, Save, ShieldCheck, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AuthDialog } from "@/components/vault/auth-dialog";
import { SiteRegistration } from "@/components/site-brand";
import { AmbientBackground } from "@/components/ambient-background";
import { Notifications } from "@/components/ui/notifications";
import { useAppearance } from "@/components/vault/appearance-settings";
import { siteSettingsInput, type SiteSettings } from "@/lib/site-settings";
import { emptySession, type SessionStatus } from "@/lib/types";
import { SYSTEM_VERSION } from "@/lib/version";
import { api } from "@/lib/utils";
import { MailSettingsForm } from "./mail-settings";
import { AdminLists } from "./admin-lists";
import { SyncPanel } from "./admin-sync";
import { ImportPanel } from "./admin-import";
import { adminListTitles, adminSections, type AdminSection } from "@/lib/admin";
import { SlidingTabs } from "./sliding-tabs";

const iconTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/x-icon", "image/vnd.microsoft.icon"]);

function adminContentScroller(root: HTMLElement) {
  const nodes = root.querySelectorAll<HTMLElement>(".admin-slider-panel:not([aria-hidden='true']), .admin-slider-panel:not([aria-hidden='true']) .admin-management");
  for (const node of nodes) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === "auto" || overflow === "scroll" || overflow === "overlay") && node.scrollHeight > node.clientHeight + 1) return node;
  }
  return null;
}

function wheelDistance(event: WheelEvent, content: HTMLElement) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return 0;
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? (parseFloat(getComputedStyle(content).lineHeight) || 16)
    : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? content.clientHeight : 1;
  return event.deltaY * unit;
}

export function AdminSettings({ initialSettings }: { initialSettings: SiteSettings }) {
  const router = useRouter();
  const { dark } = useAppearance();
  const [section, setSection] = useState<"settings" | AdminSection>("settings");
  const [settingsTab, setSettingsTab] = useState<"website" | "mail" | "sync" | "import">("website");
  const [saved, setSaved] = useState(initialSettings);
  const [draft, setDraft] = useState(initialSettings);
  const [session, setSession] = useState<SessionStatus>(emptySession);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [iconFailed, setIconFailed] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);

  const checkSession = useCallback(async () => {
    try { setSession(await api<SessionStatus>("session")); setError(""); }
    catch { setError("无法连接服务器，请重试。"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => { void checkSession(); }, 0);
    const locked = () => { setSession((value) => ({ ...value, authenticated: false, user: null })); setAuthOpen(true); };
    window.addEventListener("mist:locked", locked);
    return () => { clearTimeout(timer); window.removeEventListener("mist:locked", locked); };
  }, [checkSession]);

  useEffect(() => {
    if (!session.authenticated) return;
    const timer = setInterval(() => { void checkSession(); }, 60000);
    return () => clearInterval(timer);
  }, [session.authenticated, checkSession]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || root.querySelector('[role="dialog"][data-state="open"]')) return;
      const content = adminContentScroller(root);
      if (!content || (event.target instanceof Node && content.contains(event.target))) return;
      const distance = wheelDistance(event, content);
      if (!distance) return;
      const limit = content.scrollHeight - content.clientHeight;
      if (distance < 0 ? content.scrollTop <= 0 : content.scrollTop >= limit - 1) return;
      event.preventDefault();
      content.scrollBy({ top: distance, behavior: "instant" });
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, []);

  function change<K extends keyof SiteSettings>(key: K, value: SiteSettings[K]) {
    setDraft((previous) => ({ ...previous, [key]: value })); setMessage(""); setError("");
    if (key === "icon") setIconFailed(false);
  }

  async function upload(file?: File) {
    if (!file) return;
    if (!iconTypes.has(file.type)) { setError("请选择 PNG、JPG、WebP 或 ICO 图片。"); return; }
    if (file.size > 48 * 1024) { setError("图标不能超过 48 KB，请压缩图片后重新选择。"); return; }
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file);
      });
      change("icon", data);
    } catch { setError("图片读取失败，请重新选择。"); }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault(); setError(""); setMessage("");
    const parsed = siteSettingsInput.safeParse(draft);
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    setBusy(true);
    try {
      const result = await api<SiteSettings>("site-settings", { method: "PUT", body: JSON.stringify(parsed.data) });
      setSaved(result); setDraft(result); setMessage("设置已保存，前台页面刷新后生效。"); router.refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "保存失败，请重试。"); }
    finally { setBusy(false); }
  }

  async function unlocked() {
    const [status, settings] = await Promise.all([api<SessionStatus>("session"), api<SiteSettings>("site-settings")]);
    setSession(status); setSaved(settings); setDraft(settings); setError("");
  }

  async function lock() {
    setBusy(true); setError("");
    try { await api("auth/lock", { method: "POST" }); setSession((value) => ({ ...value, authenticated: false, user: null })); setDraft(saved); setMessage(""); }
    catch (err) { setError(err instanceof Error ? err.message : "锁定失败，请重试。"); }
    finally { setBusy(false); }
  }

  const isAdmin = !loading && session.authenticated && session.user?.role === "admin";
  const showRecords = isAdmin && section !== "settings";
  return <div ref={rootRef} className="app-root admin-root" data-admin-list-view={showRecords || undefined} data-admin-settings-view={isAdmin && section === "settings" || undefined}>
    <AmbientBackground />
    <main className="admin-shell">
      <header className="admin-topbar"><Link href="/" className="admin-back"><ArrowLeft size={16} />返回空间</Link><span className="admin-brand"><ShieldCheck size={15} />网站管理<span className="admin-version">V {SYSTEM_VERSION}</span></span>{session.authenticated ? <Button size="sm" variant="ghost" disabled={busy} onClick={lock}><LockKeyhole size={14} />锁定</Button> : <span className="admin-header-spacer" />}</header>
      {loading ? <div className="admin-gate" role="status"><Loader2 size={26} className="spin" /><p>正在验证身份…</p></div> : !session.authenticated ? <div className="admin-gate">
        <div className="auth-emblem"><LockKeyhole size={27} strokeWidth={1.5} /></div>
        <h1>管理你的空间</h1><p>{session.initialized ? "使用管理员账号登录，管理外观、备案信息与注册权限。" : "首次使用，请创建管理员账号与个人空间。"}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <Button onClick={() => setAuthOpen(true)}><LockKeyhole size={16} />{session.initialized ? "登录管理后台" : "创建管理员空间"}</Button>
        <button className="admin-retry" onClick={() => { setLoading(true); void checkSession(); }}>重新验证</button>
      </div> : session.user?.role !== "admin" ? <div className="admin-gate"><div className="auth-emblem"><ShieldCheck size={27} /></div><h1>仅管理员可访问</h1><p>当前账号没有网站管理权限。你仍然可以管理自己的个人空间。</p><Link href="/" className="admin-back"><ArrowLeft size={16} />返回我的空间</Link><Button variant="ghost" onClick={lock}>退出当前账号</Button></div> : <>
      <SlidingTabs value={section} onValueChange={setSection} label="后台管理导航" items={[
        { value: "settings", label: "网站设置", content: <div className="admin-content">
        <SlidingTabs value={settingsTab} onValueChange={setSettingsTab} label="设置分类" className="admin-settings-tabs" indicator items={[
          { value: "website", label: "网站设置", content:
        <form className="admin-form" onSubmit={save}>
          <div className="admin-section-heading"><h2>网站设置</h2><p>保存后应用到网站标题、标识与页面底部。</p></div>
          <fieldset disabled={busy} className="admin-fields">
            <label className="registration-setting" htmlFor="registration-open"><div><strong>开放注册</strong><p>开启后，访客可注册独立的个人空间；关闭后，已有账号仍可登录。</p></div><input id="registration-open" type="checkbox" role="switch" checked={draft.registrationOpen} onChange={(e) => change("registrationOpen", e.target.checked)} /><span className="registration-toggle" aria-hidden="true" /></label>
            <label className="registration-setting" htmlFor="site-monitor"><div><strong>站点检测</strong><p>关闭后，定时检测脚本将不再检查站点状态；检测结果不会再写入站点详情。</p></div><input id="site-monitor" type="checkbox" role="switch" checked={draft.siteMonitor} onChange={(e) => change("siteMonitor", e.target.checked)} /><span className="registration-toggle" aria-hidden="true" /></label>
            <div className="admin-field-divider" />
            <div className="field"><label htmlFor="site-title">网站标题</label><Input id="site-title" value={draft.title} onChange={(event) => change("title", event.target.value)} required maxLength={60} placeholder="给你的空间起个名字" /><p className="field-help">显示在浏览器标签页与侧栏顶部。</p></div>
            <div className="field"><label htmlFor="site-icon">网站图标</label><div className="admin-icon-row"><div className="admin-icon-preview">{draft.icon && !iconFailed ? <img src={draft.icon} alt="网站图标预览" referrerPolicy="no-referrer" onError={() => setIconFailed(true)} /> : <ImagePlus size={25} strokeWidth={1.3} />}</div><div><Button type="button" variant="secondary" size="sm" onClick={() => fileInput.current?.click()}><Upload size={14} />上传图标</Button><span>PNG、JPG、WebP、ICO · 最大 48 KB</span></div>{draft.icon && <Button type="button" variant="ghost" size="icon" aria-label="恢复默认图标" onClick={() => change("icon", "")}><X size={15} /></Button>}</div>
              <input ref={fileInput} type="file" className="sr-only" tabIndex={-1} accept="image/png,image/jpeg,image/webp,image/x-icon,image/vnd.microsoft.icon,.ico" aria-label="选择网站图标" onChange={(event) => { void upload(event.target.files?.[0]); event.target.value = ""; }} />
              <Input id="site-icon" type="url" value={draft.icon.startsWith("data:") ? "" : draft.icon} onChange={(event) => change("icon", event.target.value)} placeholder={draft.icon.startsWith("data:") ? "已选择本地图标，也可填写图片网址替换" : "或填写图标网址：https://…"} maxLength={2048} />
              <p className="field-help">用于浏览器标签页与网站标识，留空使用默认图标。</p>{iconFailed && <p className="form-error" role="alert">图标无法预览，请检查地址或重新上传。</p>}
            </div>
            <div className="admin-field-divider" />
            <div className="field"><label htmlFor="site-registration">底部备案号<span className="admin-optional">选填</span></label><Input id="site-registration" value={draft.registration} onChange={(event) => change("registration", event.target.value)} maxLength={120} placeholder="例如：粤ICP备12345678号" /><p className="field-help">填写后显示在页脚，点击可在新标签页打开工信部备案查询。留空则不显示。</p></div>
          </fieldset>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="admin-save-row"><span role="status" className={message ? "admin-saved" : ""}>{message ? <><Check size={14} />{message}</> : dirty ? "有尚未保存的修改" : "设置已同步"}</span><Button type="submit" disabled={busy || !dirty}>{busy ? <Loader2 size={16} className="spin" /> : <Save size={16} />}{busy ? "保存中…" : "保存设置"}</Button></div>
        </form> },
          { value: "mail", label: "邮件功能", content: <MailSettingsForm /> },
          { value: "sync", label: "数据同步", content: <SyncPanel /> },
          { value: "import", label: "导入导出", content: <ImportPanel /> },
        ]} />
      </div> },
        ...adminSections.map((value) => ({
          value, label: adminListTitles[value], content: <AdminLists section={value} active={section === value} onAccessChanged={checkSession} />,
        })),
      ]} /></>}
    </main>
    <SiteRegistration settings={saved} />
    <AuthDialog open={authOpen} onOpenChange={setAuthOpen} status={session} admin onSuccess={unlocked} />
    <Notifications dark={dark} />
  </div>;
}
