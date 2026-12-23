"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import * as Popover from "@radix-ui/react-popover";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { Archive, ArrowDownWideNarrow, ArrowUpRight, Check, ChevronRight, Command, Folder, Globe2, Grid2X2, KeyRound, List, Loader2, LockKeyhole, LogIn, LogOut, Menu, Moon, MousePointer2, NotebookPen, Palette, PanelLeftClose, PanelLeftOpen, Plus, Search, ShieldCheck, SlidersHorizontal, Sun, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { Notifications } from "@/components/ui/notifications";
import { SearchSelect } from "@/components/ui/search-select";
import { InputSweep } from "@/components/ui/input-sweep";
import type { ExpandableSearchHandle } from "@/components/ui/expandable-search";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, cn, SESSION_LOCK_SIGNAL } from "@/lib/utils";
import type { Category, CategoryInput, CategoryPosition, CredentialInput, SessionStatus, Site, SiteInput, UserProfile, VaultData } from "@/lib/types";
import { descendantIds, flattenCategories } from "@/lib/categories";
import { groupSitesByCategory, MAX_PINNED_SITES, siteCollections, type SiteFilter } from "@/lib/sites";
import { emptySession } from "@/lib/types";
import { SpaceIcon, ProfileSettings, type ProfileSettingsHandle } from "./space-profile";
import { AccountInfoSettings, type AccountInfoSettingsHandle } from "./account-info-dialog";
import { TwoFactorSettings, type TwoFactorSettingsHandle } from "./two-factor-dialog";
import { AuthDialog } from "./auth-dialog";
import { SiteForm } from "./site-form";
import { SiteCard } from "./site-card";
import { MobileSiteTools } from "./mobile-site-tools";
import { ArchivedSites } from "./archived-sites";
import { CategoryDialog } from "./category-dialog";
import { CategoryIcon } from "./category-icon";
import { CredentialDialog, CredentialSettings, type CredentialSettingsHandle } from "./credential-dialog";
import { SiteDetail } from "./site-detail";
import { SiteAccessDialog } from "./site-access-dialog";
import { SiteBrand, SiteRegistration } from "@/components/site-brand";
import type { SiteSettings } from "@/lib/site-settings";
import { palettes } from "@/lib/appearance";
import { AmbientBackground } from "@/components/ambient-background";
import { AppearanceSettings, useAppearance } from "./appearance-settings";
import { Braces, Clock, Dices, FileKey2, Hash, KeySquare, Percent, Wrench } from "lucide-react";
import { CertificatePanel } from "./certificate-panel";
import { Memo, type MemoHandle } from "./memo";
import { NotesPanel } from "./notes-panel";
import { HITOKOTO_COOKIE, type Hitokoto } from "@/lib/hitokoto";
import { readWorkspaceSelection, rememberWorkspaceSelection, useSidebarState } from "./sidebar-state";
import { useWorkspaceCategory, useWorkspaceHandoff, type WorkspaceJump } from "./workspace-scroll";
import { restoreWorkspaceSelection, workspaceNeighbors, type CategoryAnchor, type ScrollDirection, type WorkspaceModule } from "@/lib/workspace-scroll";

const ToolPanel = dynamic(() => import("./tool-panel"));
const workspaceTools = [
  { id: "json", label: "JSON 工具", icon: Braces },
  { id: "url-codec", label: "URL 编码 / 解码", icon: Percent },
  { id: "random", label: "随机字符生成", icon: Dices },
  { id: "aes", label: "AES 密钥生成", icon: KeyRound },
  { id: "rsa", label: "RSA 密钥对生成", icon: KeySquare },
  { id: "hash", label: "文本哈希生成器", icon: Hash },
  { id: "timestamp", label: "时间戳转换器", icon: Clock },
] as const;
type Filter = Exclude<SiteFilter, CategoryAnchor | "archived"> | "notes" | typeof workspaceTools[number]["id"];
const emptyVault = (): VaultData => ({ categories: [], credentials: [], sites: [], certificates: [] });
const siteSortOptions = [{ value: "default", label: "默认排序" }, { value: "name", label: "名称排序" }, { value: "updated", label: "最近更新" }, { value: "clicks", label: "点击次数" }];
function categoryJump(categories: Category[], category: CategoryAnchor): WorkspaceJump {
  const firstCategory = flattenCategories(categories)[0]?.category.id ?? "uncategorized";
  if (category === firstCategory) return { position: "top" };
  return { position: "category", anchors: typeof category === "number" ? [...descendantIds(categories, category)] : [category] };
}

function revealScrollItem(scroller: HTMLElement | null, element?: HTMLElement | null) {
  if (!scroller?.clientHeight || !element) return;
  const panel = scroller.getBoundingClientRect();
  const item = element.getBoundingClientRect();
  if (item.top < panel.top) scroller.scrollTop += item.top - panel.top - 8;
  else if (item.bottom > panel.bottom) scroller.scrollTop += item.bottom - panel.bottom + 8;
}

function revealSidebarSelection(sidebar: HTMLElement | null) {
  revealScrollItem(sidebar, sidebar?.querySelector<HTMLElement>(".nav-item[aria-current]"));
}

export function Dashboard({ settings, hitokoto }: { settings: SiteSettings; hitokoto: Hitokoto }) {
  const [data, setData] = useState<VaultData>(emptyVault); const [locked, setLocked] = useState(true);
  const [status, setStatus] = useState<SessionStatus>(emptySession);
  const [loading, setLoading] = useState(true); const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState<Filter>("all"); const [search, setSearch] = useState("");
  const [jump, setJump] = useState<WorkspaceJump | null>(null);
  const workspaceOwner = useRef<number | null>(null);
  const { sidebarCollapsed, collapsedCategories, toggleSidebar, toggleCategory } = useSidebarState(status.user?.id);
  const [view, setView] = useState<"grid" | "list">("grid"); const [sort, setSort] = useState("default");
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [activeCardMenuId, setActiveCardMenuId] = useState<string | null>(null);
  const mobileToolsTriggerRef = useRef<HTMLButtonElement>(null);
  const [authOpen, setAuthOpen] = useState(false); const [categoryOpen, setCategoryOpen] = useState(false); const [settingsOpen, setSettingsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef<ProfileSettingsHandle>(null);
  const profileTriggerRef = useRef<HTMLButtonElement>(null);
  const [accountInfoOpen, setAccountInfoOpen] = useState(false);
  const accountInfoRef = useRef<AccountInfoSettingsHandle>(null);
  const accountInfoTriggerRef = useRef<HTMLButtonElement>(null);
  const [twoFactorOpen, setTwoFactorOpen] = useState(false);
  const twoFactorRef = useRef<TwoFactorSettingsHandle>(null);
  const twoFactorTriggerRef = useRef<HTMLButtonElement>(null);
  const [credentialSettingsOpen, setCredentialSettingsOpen] = useState(false);
  const credentialSettingsRef = useRef<CredentialSettingsHandle>(null);
  const credentialSettingsTriggerRef = useRef<HTMLButtonElement>(null);
  const [archivedSitesOpen, setArchivedSitesOpen] = useState(false);
  const archivedSitesTriggerRef = useRef<HTMLButtonElement>(null);
  const returnToSettingsRef = useRef<"account" | "two-factor" | "credentials" | "profile" | "archive" | null>(null);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [sessionAction, setSessionAction] = useState<"lock" | "logout" | null>(null);
  const [preferencesSaving, setPreferencesSaving] = useState(false);
  // Settings subviews share a dialog and backdrop so returning stays steady.
  const settingsVisible = settingsOpen && !authOpen && !appearanceOpen;
  const [mobileOpen, setMobileOpen] = useState(false); const [siteForm, setSiteForm] = useState<{ site?: Site; defaultCategory?: number } | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [credentialDialog, setCredentialDialog] = useState<{ credentialId?: number; siteId?: number } | null>(null);
  const [selectedSiteId, setSelectedSiteId] = useState<number | null>(null);
  const [unlockedAccess, setUnlockedAccess] = useState<Set<number>>(() => new Set());
  const [accessPrompt, setAccessPrompt] = useState<{ id: number; name: string; intent: "visit"; url: string } | { id: number; name: string; intent: "detail" } | null>(null);
  const appearance = useAppearance();
  const { dark, palette, wide, updateAppearance } = appearance;
  const [today, setToday] = useState(""); const searchRef = useRef<HTMLInputElement>(null);
  const panelSearchRef = useRef<ExpandableSearchHandle>(null);
  const [mobilePanelToolsSlot, setMobilePanelToolsSlot] = useState<HTMLDivElement | null>(null);
  // Reset only the tool popovers when space settings opens, not the active panel or its filters.
  const mobileToolsKey = settingsOpen ? "space-settings" : "workspace";
  const desktopSidebarRef = useRef<HTMLElement>(null);
  const mobileSidebarContentRef = useRef<HTMLDivElement>(null);
  const setMobileSidebarContent = useCallback((content: HTMLDivElement | null) => {
    mobileSidebarContentRef.current = content;
    // The dialog portal may mount after the dashboard's selection effect.
    revealSidebarSelection(content);
  }, []);
  const scrollGutterRef = useRef<HTMLDivElement>(null);
  const workspaceContentRef = useRef<HTMLDivElement>(null);
  const requestVersion = useRef(0);
  const pinBusy = useRef(false);
  const memoRef = useRef<MemoHandle>(null);
  const [notesVersion, setNotesVersion] = useState(0);
  const [notesOwnerId, setNotesOwnerId] = useState<number | null>(null);
  const notesChanged = useCallback(() => setNotesVersion((value) => value + 1), []);

  useEffect(() => {
    if (!accountInfoOpen && !twoFactorOpen && !credentialSettingsOpen && !profileOpen && !archivedSitesOpen && settingsVisible && returnToSettingsRef.current) {
      const trigger = { account: accountInfoTriggerRef, "two-factor": twoFactorTriggerRef, credentials: credentialSettingsTriggerRef, profile: profileTriggerRef, archive: archivedSitesTriggerRef }[returnToSettingsRef.current];
      returnToSettingsRef.current = null;
      const button = trigger.current;
      button?.focus({ preventScroll: true });
      const body = button?.closest<HTMLElement>(".settings-dialog-body");
      if (body && body.scrollHeight > body.clientHeight) revealScrollItem(body, button);
    }
  }, [accountInfoOpen, twoFactorOpen, credentialSettingsOpen, profileOpen, archivedSitesOpen, settingsVisible]);

  useEffect(() => {
    document.cookie = `${HITOKOTO_COOKIE}=${hitokoto.index}; Path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  }, [hitokoto.index]);

  const restoreWorkspace = useCallback((user: UserProfile | null, categories: Category[]) => {
    workspaceOwner.current = user?.id ?? null;
    const selection = user ? restoreWorkspaceSelection(readWorkspaceSelection(user.id), categories, {
      certificates: user.certificateAccess === "enabled", notes: user.notesAccess === "enabled",
    }) : null;
    setNotesOwnerId(selection === "notes" && user ? user.id : null);
    setFilter(selection === "certificates" || selection === "notes" ? selection : "all");
    setJump(typeof selection === "number" || selection === "uncategorized" ? categoryJump(categories, selection) : { position: "top" });
  }, []);

  const load = useCallback(async () => {
    const version = ++requestVersion.current;
    setLoadError("");
    try {
      const result = await api<SessionStatus>("session"); if (version !== requestVersion.current) return;
      const value = await api<VaultData>(result.authenticated ? "vault" : "public/sites");
      if (version !== requestVersion.current) return;
      setData(value); setLocked(!result.authenticated);
      const user = result.authenticated ? result.user : null;
      if (workspaceOwner.current !== (user?.id ?? null)) restoreWorkspace(user, value.categories);
      else setFilter((current) => (current === "certificates" && user?.certificateAccess !== "enabled") || (current === "notes" && user?.notesAccess !== "enabled") ? "all" : current);
      setStatus(result);
    } catch { setLoadError("暂时无法连接服务器"); }
    finally { if (version === requestVersion.current) setLoading(false); }
  }, [restoreWorkspace]);
  useEffect(() => { const timer = setTimeout(() => { void load(); }, 0); return () => clearTimeout(timer); }, [load]);
  useEffect(() => {
    const timer = setTimeout(() => {
      setToday(new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" }).format(new Date()));
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  const resetLocked = useCallback(() => {
    const version = ++requestVersion.current;
    returnToSettingsRef.current = null;
    setData(emptyVault()); setLocked(true); setUnlockedAccess(new Set()); setAccessPrompt(null); setStatus((value) => ({ ...value, authenticated: false, user: null })); setProfileOpen(false); setAccountInfoOpen(false); setTwoFactorOpen(false);
    setCredentialSettingsOpen(false); setArchivedSitesOpen(false);
    setSelectedSiteId(null); setSiteForm(null); setCredentialDialog(null); setCategoryOpen(false); setSettingsOpen(false); setSearch("");
    restoreWorkspace(null, []);
    setLoading(true); setLoadError("");
    void api<VaultData>("public/sites").then((value) => {
      if (version === requestVersion.current) setData(value);
    }).catch(() => {
      if (version === requestVersion.current) setLoadError("公开站点加载失败");
    }).finally(() => { if (version === requestVersion.current) setLoading(false); });
  }, [restoreWorkspace]);
  useEffect(() => {
    const onLocked = () => { resetLocked(); setAuthOpen(true); toast.info("保险库已锁定，请重新解锁"); };
    const onNotesDisabled = () => {
      setNotesOwnerId(null);
      setStatus((current) => current.user ? { ...current, user: { ...current.user, notesAccess: "disabled" } } : current);
      setFilter((current) => current === "notes" ? "all" : current);
      toast.warning("当前账号未获得随手记授权", { id: "notes-access" });
    };
    const onStorage = (event: StorageEvent) => { if (event.key === SESSION_LOCK_SIGNAL && event.newValue) resetLocked(); };
    window.addEventListener("mist:locked", onLocked); window.addEventListener("mist:notes-disabled", onNotesDisabled);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("mist:locked", onLocked); window.removeEventListener("mist:notes-disabled", onNotesDisabled);
      window.removeEventListener("storage", onStorage);
    };
  }, [resetLocked]);
  useEffect(() => {
    if (locked) return;
    const check = () => { const version = requestVersion.current; api<SessionStatus>("session").then((value) => {
      if (version !== requestVersion.current) return;
      if (!value.authenticated) { resetLocked(); toast.info("空间已自动锁定"); }
      else if (value.user?.id !== status.user?.id) { resetLocked(); void load(); }
      else if (value.user?.certificateAccess !== status.user?.certificateAccess) { void load(); }
      else {
        setStatus(value);
        if (value.user?.notesAccess !== "enabled") setFilter((current) => current === "notes" ? "all" : current);
        if (value.user?.certificateAccess !== "enabled") {
          setData((current) => current.certificates.length ? { ...current, certificates: [] } : current);
          setFilter((current) => current === "certificates" ? "all" : current);
        }
      }
    }).catch(() => { /* reconnect on next user action */ }); };
    const timer = setInterval(check, 60000); window.addEventListener("focus", check);
    return () => { clearInterval(timer); window.removeEventListener("focus", check); };
  }, [locked, resetLocked, load, status.user?.id, status.user?.certificateAccess]);
  const focusSiteSearch = useCallback(() => {
    const input = searchRef.current;
    if (!input) return;
    // Reveal the mobile input before focusing it, within the tap or key event.
    if (!input.getClientRects().length) flushSync(() => setMobileSearchOpen(true));
    input.focus({ preventScroll: true });
  }, []);
  function closeMobileSearch() {
    setMobileSearchOpen(false);
    mobileToolsTriggerRef.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      const editing = event.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName);
      if ((event.key === "k" && (event.ctrlKey || event.metaKey)) || (event.key === "/" && !editing)) {
        if (document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        if (panelSearchRef.current) panelSearchRef.current.focus();
        else focusSiteSearch();
      }
    };
    document.addEventListener("keydown", keyboard); return () => document.removeEventListener("keydown", keyboard);
  }, [focusSiteSearch]);

  const refresh = useCallback(async () => {
    if (!locked) {
      const version = requestVersion.current;
      try { const value = await api<VaultData>("vault"); if (version === requestVersion.current) setData(value); }
      catch { setLoadError("列表更新失败"); toast.error("数据已保存，请重新连接更新列表"); }
    }
  }, [locked]);
  async function authenticated() {
    const version = ++requestVersion.current;
    const result = await api<SessionStatus>("session"); const value = await api<VaultData>("vault");
    if (version !== requestVersion.current) return;
    setStatus(result); setData(value); setLocked(false); setLoading(false); setLoadError(""); setSearch("");
    restoreWorkspace(result.user, value.categories);
    toast.success("日子如常，好在你如期归来");
  }
  async function endSession(action: "lock" | "logout") {
    if (sessionAction) return;
    setSessionAction(action);
    try {
      await memoRef.current?.save();
      // 锁定只撤销会话并清密钥，浏览器上的受信任设备标记保留，下次解锁只需密码；
      // 退出登录会清除设备标记，下次登录若开启两步验证则重新验证。
      await api(action === "logout" ? "auth/logout" : "auth/lock", { method: "POST" });
      resetLocked(); setAuthOpen(false); setMobileOpen(false);
      toast.success(action === "logout" ? "每次再见都为下一次重逢" : "空间已锁定");
    } catch (err) { toast.error(err instanceof Error ? err.message : action === "logout" ? "退出失败，请重试" : "锁定失败，请重试"); }
    finally { setSessionAction(null); }
  }
  async function toggleQuickJump() {
    if (!status.user || preferencesSaving) return;
    const version = requestVersion.current;
    const userId = status.user.id;
    setPreferencesSaving(true);
    try {
      const user = await api<UserProfile>("profile/preferences", { method: "PUT", body: JSON.stringify({ siteQuickJump: !status.user.siteQuickJump }) });
      if (version !== requestVersion.current) return;
      setStatus((current) => current.user?.id === userId ? { ...current, user } : current);
      toast.success(user.siteQuickJump ? "已开启站点快速跳转" : "已关闭站点快速跳转");
    } catch (err) {
      if (version === requestVersion.current) toast.error(err instanceof Error ? err.message : "设置保存失败，请重试");
    } finally { setPreferencesSaving(false); }
  }
  function requireUnlocked(action: () => void) {
    if (locked) { setAuthOpen(true); setMobileOpen(false); return; }
    action();
  }
  function openNewSite() {
    requireUnlocked(() => {
      setMobileOpen(false);
      const defaultCategory = typeof selectedCategory === "number" ? selectedCategory : undefined;
      setSiteForm({ defaultCategory });
    });
  }
  async function saveSite(values: SiteInput, id?: number) {
    await api(id ? `sites/${id}` : "sites", { method: id ? "PUT" : "POST", body: JSON.stringify(values) });
    if (id) setUnlockedAccess((current) => { const next = new Set(current); next.delete(id); return next; });
    await refresh(); toast.success(id ? "站点已更新" : "站点已添加");
  }
  async function pinSite(site: Site) {
    if (pinBusy.current) return;
    if (!site.pinned && data.sites.filter((item) => item.pinned).length >= MAX_PINNED_SITES) {
      toast.warning(`每个用户最多置顶 ${MAX_PINNED_SITES} 个站点，请先取消其他置顶`); return;
    }
    pinBusy.current = true;
    try {
      await api(`sites/${site.id}/pin`, { method: "PUT", body: JSON.stringify({ pinned: !site.pinned }) });
      await refresh(); toast.success(site.pinned ? "已取消置顶" : "站点已置顶");
    } finally { pinBusy.current = false; }
  }
  async function changeSiteArchive(site: Site, archived: boolean) {
    const version = requestVersion.current;
    const result = await api<Pick<Site, "archivedAt">>(`sites/${site.id}/archive`, { method: "PUT", body: JSON.stringify({ archived }) });
    if (version !== requestVersion.current) return;
    setData((current) => ({ ...current, sites: current.sites.map((item) => item.id === site.id ? {
      ...item, archivedAt: result.archivedAt, pinned: false, isPublic: false,
      ...(archived ? {} : { status: 0, checkedAt: null, checkError: "" }),
    } : item) }));
    toast.success(archived ? "站点已归档" : "已取消归档，站点仍为私有");
    await refresh();
  }
  function openSiteTab(url: string) {
    const popup = window.open("", "_blank");
    if (!popup) return false;
    popup.opener = null;
    popup.location.replace(url);
    return true;
  }
  function requestVisit(site: Site, url: string, event?: { preventDefault(): void }) {
    event?.preventDefault();
    if (site.hasAccessPassword && !unlockedAccess.has(site.id)) {
      setAccessPrompt({ id: site.id, name: site.name, intent: "visit", url });
      return;
    }
    if (openSiteTab(url)) void visitSite(site.id, url);
    else toast.error("浏览器拦截了新标签页，请允许弹窗后重试");
  }
  function openSiteDetail(site: Site) {
    if (site.hasAccessPassword && !unlockedAccess.has(site.id)) {
      setAccessPrompt({ id: site.id, name: site.name, intent: "detail" });
      return;
    }
    setSelectedSiteId(site.id);
  }
  async function confirmAccess(password: string) {
    if (!accessPrompt) return;
    const prompt = accessPrompt;
    await api(locked ? `public/sites/${prompt.id}/access` : `sites/${prompt.id}/access`, { method: "POST", body: JSON.stringify({ password }) });
    setUnlockedAccess((current) => new Set(current).add(prompt.id));
    setAccessPrompt(null);
    if (prompt.intent === "detail") {
      setSelectedSiteId(prompt.id);
      return;
    }
    if (openSiteTab(prompt.url)) void visitSite(prompt.id, prompt.url);
    else toast.success("访问密码已验证，请再次点击打开");
  }
  async function visitSite(siteId: number, url: string) {
    if (locked) return;
    const version = requestVersion.current;
    try {
      const stats = await api<Pick<Site, "clickCount" | "lastClickedAt">>(`sites/${siteId}/clicks`, { method: "POST", body: JSON.stringify({ url }), keepalive: true });
      if (version !== requestVersion.current) return;
      setData((current) => ({ ...current, sites: current.sites.map((site) => site.id === siteId && stats.clickCount >= site.clickCount ? { ...site, ...stats } : site) }));
    } catch { if (version === requestVersion.current) toast.error("本次点击统计未保存"); }
  }
  async function deleteSite(id: number) {
    await api(`sites/${id}`, { method: "DELETE" });
    await refresh(); toast.success("站点已删除，关联凭据已保留");
  }
  async function saveCategory(values: CategoryInput, id?: number) {
    await api(id ? `categories/${id}` : "categories", { method: id ? "PUT" : "POST", body: JSON.stringify(values) });
    await refresh(); toast.success("分类已保存");
  }
  async function reorderCategories(positions: CategoryPosition[]) {
    const version = requestVersion.current;
    const categories = await api<Category[]>("categories/order", { method: "PUT", body: JSON.stringify({ categories: positions }) });
    if (version === requestVersion.current) setData((current) => ({ ...current, categories }));
    toast.success("分类顺序与层级已保存");
  }
  async function deleteCategory(id: number) {
    await api(`categories/${id}`, { method: "DELETE" });
    await refresh();
    toast.success("分类已删除，站点已移至未分类");
  }
  async function saveCredential(values: CredentialInput, id?: number) {
    const saved = await api<{ id: number }>(id ? `credentials/${id}` : "credentials", { method: id ? "PUT" : "POST", body: JSON.stringify(values) });
    await refresh(); toast.success("凭据已保存");
    return saved.id;
  }
  async function deleteCredential(id: number) {
    const version = requestVersion.current;
    await api(`credentials/${id}`, { method: "DELETE" });
    if (version !== requestVersion.current) return;
    setData((current) => ({
      ...current,
      credentials: current.credentials.filter((item) => item.id !== id),
      sites: current.sites.map((site) => site.credentialId === id ? { ...site, credentialId: null } : site),
    }));
    toast.success("凭据已删除");
  }
  async function associateCredential(siteId: number, credentialId: number) {
    const site = data.sites.find((item) => item.id === siteId);
    if (!site) throw new Error("站点不存在，请刷新后重试");
    const version = requestVersion.current;
    await api(`sites/${siteId}`, { method: "PUT", body: JSON.stringify({ ...site, credentialId }) });
    if (version !== requestVersion.current) return;
    await refresh(); setCredentialDialog(null); toast.success("已将凭据的账号密码复制到这个站点");
  }
  function toggleTheme() { updateAppearance({ dark: !dark }); }

  const categoryEntries = useMemo(() => flattenCategories(data.categories), [data.categories]);
  const visibleCategories = categoryEntries.filter(({ category }) => {
    let parentId = category.parentId;
    while (parentId !== null) {
      if (collapsedCategories.has(parentId)) return false;
      parentId = data.categories.find((parent) => parent.id === parentId)?.parentId ?? null;
    }
    return true;
  });
  const activeTool = workspaceTools.find(tool => tool.id === filter);
  const siteFilter = filter === "certificates" || filter === "pinned" ? filter : "all";
  const { pinned, mainSites } = useMemo(() => siteCollections(data, siteFilter, search, sort), [data, siteFilter, search, sort]);
  const archivedSites = useMemo(() => !locked ? siteCollections(data, "archived", "", "default").mainSites : [], [data, locked]);
  const sitesView = !locked && filter === "all";
  const groupedSites = useMemo(() => sitesView
    ? groupSitesByCategory(data.categories, mainSites, !search.trim()) : null, [sitesView, data.categories, mainSites, search]);
  const userId = status.user?.id;
  const rememberCategory = useCallback((category: CategoryAnchor | null) => {
    if (userId !== undefined && !search.trim()) rememberWorkspaceSelection(userId, category);
  }, [userId, search]);
  const notesAllowed = !locked && status.user?.notesAccess === "enabled";
  const certificateAllowed = !locked && status.user?.certificateAccess === "enabled";
  const notesView = filter === "notes" && notesAllowed;
  const certificateView = filter === "certificates" && certificateAllowed;
  const showSiteToolbar = !activeTool && !notesView && !certificateView;
  const hasPins = !loading && pinned.length > 0;
  const scrollCategory = useWorkspaceCategory(workspaceContentRef, loading ? null : groupedSites, jump, rememberCategory, showSiteToolbar);
  let selectedCategory = sitesView ? scrollCategory ?? categoryEntries[0]?.category.id ?? "uncategorized" : null;
  // When a subtree is collapsed, mark its nearest visible ancestor rather than opening it without permission.
  if (typeof selectedCategory === "number") {
    let ancestor: number | null = selectedCategory;
    while (ancestor !== null && !visibleCategories.some(({ category }) => category.id === ancestor)) {
      ancestor = data.categories.find((category) => category.id === ancestor)?.parentId ?? null;
    }
    selectedCategory = ancestor;
  }
  useEffect(() => {
    revealSidebarSelection(mobileOpen ? mobileSidebarContentRef.current : desktopSidebarRef.current);
  }, [filter, selectedCategory, mobileOpen]);
  const navigate = useCallback((value: Filter, direction?: ScrollDirection) => {
    // Keep an unsaved note draft when a scroll gesture leaves the page.
    if (userId !== undefined) {
      if (value === "notes") setNotesOwnerId(userId);
      if (value === "certificates" || value === "notes") rememberWorkspaceSelection(userId, value);
    }
    setFilter(value);
    setSearch("");
    setJump({ position: direction === -1 ? "bottom" : "top", handoffDirection: direction });
  }, [userId]);
  function chooseFilter(value: Filter) { setMobileOpen(false); navigate(value); }
  function chooseCategory(category: CategoryAnchor) {
    if (userId !== undefined) rememberWorkspaceSelection(userId, category);
    setFilter("all"); setMobileOpen(false); setSearch(""); setJump(categoryJump(data.categories, category));
  }
  const onHandoff = useCallback((destination: WorkspaceModule, direction: ScrollDirection) => {
    navigate(destination === "sites" ? "all" : destination, direction);
  }, [navigate]);
  const canHandoff = !loading && (notesView || certificateView || (sitesView && !search.trim()));
  const { previous, next } = workspaceNeighbors(notesView ? "notes" : certificateView ? "certificates" : "sites", {
    certificates: certificateAllowed, notes: notesAllowed,
  });
  useWorkspaceHandoff(workspaceContentRef, scrollGutterRef, canHandoff ? previous : null, canHandoff ? next : null, jump, onHandoff);
  const searchHint = locked ? "搜索公开站点、网址或标签" : "搜索站点、网址、标签或账号";
  const showCardPins = data.sites.filter((site) => site.pinned).length < MAX_PINNED_SITES;
  const selectedSite = data.sites.find((site) => site.id === selectedSiteId);
  const canLock = status.authenticated && !locked;
  const heading = notesView ? "随手记" : search ? "搜索结果" : locked ? "公开站点" : certificateView ? "证书监测" : filter === "pinned" ? "置顶站点" : (status.user?.spaceName || "我的空间");
  const showWorkspaceTitle = search.length > 0;

  function workspaceLockButton(mobile = false) {
    return canLock && <Tooltip content="锁定空间" side={mobile ? "bottom" : undefined}>
      <button type="button" className={mobile ? "mobile-workspace-lock" : "workspace-lock"} aria-label="锁定空间" disabled={sessionAction !== null} aria-busy={sessionAction === "lock"} onClick={() => void endSession("lock")}>
        {sessionAction === "lock" ? <Loader2 size={17} className="spin" aria-hidden="true" /> : <LockKeyhole size={17} aria-hidden="true" />}
      </button>
    </Tooltip>;
  }

  function sidebar(compact = false) { return <>
    <div className="sidebar-section-title"><span>{locked ? "公开站点" : "我的站点"}</span>{!locked && <div className="sidebar-section-actions">
      <Tooltip content="添加站点"><button type="button" aria-label="添加站点" aria-haspopup="dialog" disabled={loading} onClick={openNewSite}><Plus size={16} aria-hidden="true" /></button></Tooltip>
      <Tooltip content="整理分类"><button type="button" aria-label="整理分类" aria-haspopup="dialog" disabled={loading} onClick={() => requireUnlocked(() => { setMobileOpen(false); setCategoryOpen(true); })}><SlidersHorizontal size={16} aria-hidden="true" /></button></Tooltip>
    </div>}</div>
    <div className="sidebar-navigation" aria-busy={loading}>
    {loading ? <div className="sidebar-loading" role="status" aria-label="正在加载分类"><span className="sr-only">正在加载分类</span>{Array.from({ length: 3 }, (_, index) => <div className="sidebar-loading-row" key={index} aria-hidden="true"><span className="dashboard-placeholder sidebar-placeholder-icon" /><span className="dashboard-placeholder sidebar-placeholder-label" /></div>)}</div> : <div className="dashboard-reveal">
    <nav className="category-nav" aria-label="网址分类">{visibleCategories.map(({ category, depth, path }) => {
      const hasChildren = data.categories.some((child) => child.parentId === category.id);
      const expanded = !collapsedCategories.has(category.id);
      return <div key={category.id} className="category-nav-entry" style={{ "--category-depth": Math.min(depth, 5) } as CSSProperties}>
        <Tooltip content={compact ? path : ""}><button type="button" className={cn("nav-item category-nav-item", selectedCategory === category.id && "active")} aria-label={path} title={compact ? undefined : path} onClick={() => chooseCategory(category.id)} aria-current={selectedCategory === category.id ? "location" : undefined}><span className="category-folder"><CategoryIcon icon={category.icon} size={16} strokeWidth={1.6} /></span><span>{category.name}</span></button></Tooltip>
        {hasChildren && <button type="button" className="category-expand" inert={compact} aria-hidden={compact || undefined} aria-label={`${expanded ? "收起" : "展开"}${category.name}`} aria-expanded={expanded} onClick={() => toggleCategory(category.id)}><ChevronRight size={13} aria-hidden="true" className={cn(expanded && "expanded")} /></button>}
      </div>;
    })}<Tooltip content={compact ? locked ? "公开" : "未分类" : ""}><button className={cn("nav-item category-nav-item", ((locked && !activeTool) || selectedCategory === "uncategorized") && "active")} aria-label={locked ? "公开" : "未分类"} aria-current={locked && !activeTool ? "page" : selectedCategory === "uncategorized" ? "location" : undefined} onClick={() => locked ? chooseFilter("all") : chooseCategory("uncategorized")}>{locked ? <Globe2 size={16} strokeWidth={1.5} /> : <Folder size={16} strokeWidth={1.5} />}<span>{locked ? "公开" : "未分类"}</span></button></Tooltip></nav>
    {certificateAllowed && <nav aria-label="监测管理"><Tooltip content={compact ? "证书监测" : ""}><button className={cn("nav-item", certificateView && "active")} aria-label="证书监测" aria-current={certificateView ? "page" : undefined} onClick={() => requireUnlocked(() => chooseFilter("certificates"))}><FileKey2 size={17} strokeWidth={1.7} /><span>证书监测</span><small>{data.certificates.length}</small></button></Tooltip></nav>}
    {notesAllowed && <nav aria-label="个人记录"><Tooltip content={compact ? "随手记" : ""}><button type="button" className={cn("nav-item", notesView && "active")} aria-label="随手记" aria-current={notesView ? "page" : undefined} onClick={() => chooseFilter("notes")}><NotebookPen size={17} strokeWidth={1.7} /><span>随手记</span></button></Tooltip></nav>}
    </div>}
    </div>
    <div className="sidebar-spacer" />
    <div className="sidebar-note-region" inert={compact} aria-hidden={compact || undefined}>
      <div className="sidebar-note-clip">
        <div className={cn("private-note", loading && "private-note-loading")} aria-hidden={loading || undefined}>
          <blockquote className="sidebar-quote">
            <p className="sidebar-quote-text">{hitokoto.text}</p>
            <p className="sidebar-quote-source">—— {hitokoto.source}</p>
          </blockquote>
        </div>
      </div>
    </div>
  </>; }
  function cards(values: Site[]) { return <div key={`${filter}-${view}-${sort}`} className={cn("site-grid", view === "list" && "site-list")}>{values.map((site) => <SiteCard key={site.id} activeMenuId={activeCardMenuId} setActiveMenuId={setActiveCardMenuId} readOnly={locked} showPin={!locked && showCardPins} quickJump={status.user?.siteQuickJump ?? false} site={site} category={data.categories.find((item) => item.id === site.categoryId)} credential={data.credentials.find((item) => item.id === site.credentialId)} list={view === "list"} onOpen={() => setSelectedSiteId(site.id)} onInspect={() => openSiteDetail(site)} onPin={() => pinSite(site).catch((err) => toast.error(err.message))} onCredential={() => site.credentialId ? setCredentialDialog({ credentialId: site.credentialId }) : setSelectedSiteId(site.id)} accessUnlocked={unlockedAccess.has(site.id)} onVisit={(url, event) => requestVisit(site, url, event)} />)}</div>; }

  function categorySections() {
    const sections = [];
    for (const { category, path, sites } of groupedSites ?? []) {
      sections.push(<section className="collection-section" key={category?.id ?? "uncategorized"} data-site-category={category?.id ?? "uncategorized"}>
        <div className="section-heading"><h2><CategoryIcon icon={category?.icon} size={15} strokeWidth={1.5} />{path}<span>{sites.length}</span></h2></div>
        {sites.length ? cards(sites) : <p className="category-empty">此分类暂无站点</p>}
      </section>);
    }
    return sections;
  }

  return <div className="app-root"><a className="skip-link" href="#workspace">跳到主内容</a><AmbientBackground />
    <div className="workspace-scroll-gutter" ref={scrollGutterRef} aria-hidden="true" />
    <div className={cn("app-shell", sidebarCollapsed && "sidebar-collapsed", wide && "wide-display")}><aside className="desktop-sidebar" id="desktop-navigation" aria-label="站点导航" ref={desktopSidebarRef}><SiteBrand settings={settings} spaceName={status.user?.spaceName} />{sidebar(sidebarCollapsed)}</aside><main className="workspace" id="workspace">
      <header className="topbar"><div className="breadcrumb"><button className="mobile-menu-button" aria-label="打开导航菜单" onClick={() => setMobileOpen(true)}><Menu size={21} /></button><span className="breadcrumb-home" aria-busy={loading}><Globe2 size={14} />{loading ? <span className="dashboard-placeholder breadcrumb-placeholder" aria-hidden="true" /> : <span className="dashboard-reveal">{status.user?.spaceName || "公开导航"}</span>}</span><span className="breadcrumb-divider">/</span><span>{activeTool?.label ?? (locked ? "公开站点" : filter === "all" ? "全部站点" : heading)}</span></div><div className="topbar-actions"><span className="today">{today}</span><Tooltip content={dark ? "切换浅色模式" : "切换深色模式"} side="bottom"><button className="topbar-icon" onClick={toggleTheme} aria-label={dark ? "切换浅色模式" : "切换深色模式"}>{dark ? <Sun size={17} /> : <Moon size={17} />}</button></Tooltip>
        <Tooltip content="主题与动效" side="bottom"><button type="button" className="topbar-icon theme-trigger" aria-label="主题与动效" onClick={() => setAppearanceOpen(true)}><Palette size={18} /></button></Tooltip>
        <Popover.Root open={toolsOpen} onOpenChange={setToolsOpen}>
          <Popover.Trigger className="workspace-tools-trigger" aria-label="工具" data-active={!!activeTool}>
            <Wrench size={18} strokeWidth={1.8} aria-hidden="true" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className="workspace-tools-menu" aria-label="工具" align="end" sideOffset={8} collisionPadding={12}>
              {workspaceTools.map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" aria-current={filter === id ? "page" : undefined} onClick={() => {
                  setToolsOpen(false);
                  if (filter !== id) chooseFilter(id);
                }}>
                  <Icon size={17} strokeWidth={1.7} aria-hidden="true" /><span>{label}</span>
                  {filter === id && <Check size={15} aria-hidden="true" />}
                </button>
              ))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        {workspaceLockButton(true)}
        {(certificateView || (notesView && notesOwnerId === userId)) && <div className="mobile-panel-tools-slot" ref={setMobilePanelToolsSlot} />}
        {showSiteToolbar && <MobileSiteTools key={mobileToolsKey} triggerRef={mobileToolsTriggerRef} query={search.trim()} view={view} sort={sort} sortOptions={siteSortOptions} onSearch={focusSiteSearch} onViewChange={setView} onSortChange={setSort} />}
        <Tooltip content={loading ? "正在加载空间" : locked ? "登录" : status.user?.username || "个人空间设置"} side="bottom"><button type="button" className="profile-button" disabled={loading} onClick={() => locked ? setAuthOpen(true) : setSettingsOpen(true)} aria-label={loading ? "正在加载空间" : locked ? "登录" : "个人空间设置"}>
          {locked ? <UserRound size={20} strokeWidth={1.7} aria-hidden="true" /> : <><SpaceIcon value={status.user?.spaceIcon || "mist"} size={20} /><span aria-hidden="true" /></>}
        </button></Tooltip>
      </div></header>
      <div className="workspace-content" ref={workspaceContentRef}>
        {loadError && <div className="connection-error" role="alert"><span>{loadError}，{locked ? "请重新连接以查看公开站点" : "请重新连接以更新列表"}。</span><button onClick={() => { setLoading(true); void load(); }}>重新连接</button></div>}
        {notesAllowed && notesOwnerId === userId && <div key={userId} hidden={!notesView}><NotesPanel active={notesView} scrollRef={workspaceContentRef} version={notesVersion} onChange={notesChanged} searchRef={notesView ? panelSearchRef : null} mobileToolsSlot={mobilePanelToolsSlot} mobileToolsKey={mobileToolsKey} wide={wide} onToggleWide={() => updateAppearance({ wide: !wide })} /></div>}
        {activeTool ? <ToolPanel id={activeTool.id} title={activeTool.label} tools={workspaceTools} onSelectTool={chooseFilter} /> : notesView ? null : certificateView && status.user ? <CertificatePanel certificates={data.certificates} userEmail={status.user.email} refresh={refresh} searchRef={panelSearchRef} mobileToolsSlot={mobilePanelToolsSlot} mobileToolsKey={mobileToolsKey} /> : <>
        <div data-site-toolbar-anchor aria-hidden="true" />
        <div className={cn("site-toolbar", hasPins && "with-pins")} data-site-toolbar>
          <div className="search-and-controls" data-mobile-search-open={mobileSearchOpen}>
            {showWorkspaceTitle && <h1 className="workspace-title" title={loading ? undefined : heading} aria-busy={loading} aria-label={loading ? "正在加载空间" : undefined}>{loading ? <span className="dashboard-placeholder heading-placeholder" aria-hidden="true" /> : <span className="dashboard-reveal">{heading}</span>}</h1>}
            <div className="search-box"><Search size={19} strokeWidth={1.7} /><input ref={searchRef} aria-label={searchHint} placeholder={`${searchHint}…`} value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              if (mobileToolsTriggerRef.current?.getClientRects().length) {
                if (!event.nativeEvent.isComposing) closeMobileSearch();
              } else { setSearch(""); searchRef.current?.blur(); }
            }} />
              <button type="button" className="site-search-clear" aria-label="清空搜索" data-empty={!search} disabled={!search} onClick={() => {
                setSearch("");
                if (mobileToolsTriggerRef.current?.getClientRects().length) focusSiteSearch();
              }}><X size={16} aria-hidden="true" /></button>
              {!search && <kbd><Command size={11} /> K</kbd>}<InputSweep />
            </div>
            <button type="button" className="mobile-site-search-close" onClick={closeMobileSearch}>收起</button>
            <div className="collection-controls">
              <div className="view-control" aria-label="显示方式"><button aria-label="网格视图" aria-pressed={view === "grid"} className={cn(view === "grid" && "active")} onClick={() => setView("grid")}><Grid2X2 size={17} /></button><button aria-label="列表视图" aria-pressed={view === "list"} className={cn(view === "list" && "active")} onClick={() => setView("list")}><List size={18} /></button></div>
              <SearchSelect label="站点排序" preserveScrollOnClose value={sort} onValueChange={setSort} className={cn("sort-control", sort !== "default" && "sort-active")} triggerIcon={<ArrowDownWideNarrow size={19} aria-hidden="true" />} searchable={false} align="end" contentClassName="site-sort-options" options={siteSortOptions} />
            </div>
          </div>
        </div>
        <div className="site-results" data-site-results>
          {hasPins && <section className="collection-section pinned-section" aria-label="置顶站点">{cards(pinned)}</section>}
          {loading ? <div className="site-grid skeleton-grid" aria-label="正在加载站点">{Array.from({ length: 10 }, (_, i) => <div key={i} className="skeleton-card"><i /><span /><span /></div>)}</div> : <>
            {locked ? <section className="collection-section">
              <div className="section-heading"><h2><Globe2 size={15} strokeWidth={1.5} aria-hidden="true" />{search ? "匹配的站点" : "公开站点"}<span>{mainSites.length}</span></h2></div>
              {cards(mainSites)}
            </section> : categorySections()}
            {!pinned.length && !mainSites.length && <div className="empty-state"><Globe2 size={36} strokeWidth={1.2} /><h2>{search ? "没有找到这个去处" : filter === "pinned" ? "常去的地方，放在最前面" : locked ? "暂无公开站点" : "留一个位置给新发现"}</h2><p>{search ? locked ? "试试站点名称、网址或标签。" : "试试站点名称、网址、标签或账号。" : filter === "pinned" ? "点击站点卡片上的图钉即可置顶，每个用户最多置顶 5 个站点。" : locked ? "还没有用户公开分享站点，登录后可在编辑站点时开启公开。" : "添加第一个站点，开始整理你的网络空间。"}</p><Button variant="secondary" onClick={() => search ? setSearch("") : filter === "pinned" ? chooseFilter("all") : openNewSite()}>{search ? "清空搜索" : filter === "pinned" ? "浏览全部站点" : locked ? "登录 / 解锁空间" : "添加第一个站点"}</Button></div>}
          </>}
        </div>
        </>}
      </div>
    </main>{!loading && <Memo ref={memoRef} key={status.user?.id ?? "local"} userId={status.user?.id} onLogin={() => setAuthOpen(true)} locking={sessionAction !== null} onNoteSaved={notesAllowed ? notesChanged : undefined} />}
    {workspaceLockButton()}
    <Tooltip content={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"}><button type="button" className="workspace-sidebar-toggle" aria-label={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"} aria-expanded={!sidebarCollapsed} aria-controls="desktop-navigation" onClick={toggleSidebar}><PanelLeftClose className="sidebar-toggle-close" size={17} aria-hidden="true" /><PanelLeftOpen className="sidebar-toggle-open" size={17} aria-hidden="true" /></button></Tooltip></div>
    <SiteRegistration settings={settings} />
    <AuthDialog open={authOpen} onOpenChange={setAuthOpen} status={status} onSuccess={authenticated} />
    {siteForm && <SiteForm key={`site-form-${siteForm.site?.id || "new"}`} open onOpenChange={(value) => !value && setSiteForm(null)} site={siteForm.site} data={data} defaultCategory={siteForm.defaultCategory} onSave={saveSite} onSaveCredential={saveCredential} onDeleteCredential={deleteCredential} onDelete={deleteSite} />}
    {categoryOpen && <CategoryDialog open onOpenChange={setCategoryOpen} data={data} onSave={saveCategory} onDelete={deleteCategory} onReorder={reorderCategories} />}
    {selectedSite && <SiteDetail key={`site-detail-${selectedSite.id}`} site={selectedSite} data={data} readOnly={locked} onClose={() => setSelectedSiteId(null)} onEdit={() => { setSiteForm({ site: selectedSite }); setSelectedSiteId(null); }} onViewCredential={(credential) => setCredentialDialog({ credentialId: credential?.id, siteId: credential ? undefined : selectedSite.id })} onPin={() => pinSite(selectedSite)} onArchive={() => changeSiteArchive(selectedSite, selectedSite.archivedAt === null)} onVisit={(url, event) => requestVisit(selectedSite, url, event)} />}
    {accessPrompt && <SiteAccessDialog siteName={accessPrompt.name} mode={accessPrompt.intent} onClose={() => setAccessPrompt(null)} onSubmit={confirmAccess} />}
    {credentialDialog && <CredentialDialog open onOpenChange={(value) => { if (!value) setCredentialDialog(null); }} initialCredentialId={credentialDialog.credentialId} defaultEditorExpanded={credentialDialog.siteId !== undefined && !data.credentials.length} defaultTitle={credentialDialog.siteId === undefined ? undefined : `${data.sites.find((site) => site.id === credentialDialog.siteId)?.name.slice(0, 78) || "站点"}账号`} data={data} onSave={saveCredential} onDelete={deleteCredential} onSelect={credentialDialog.siteId === undefined ? undefined : (id) => associateCredential(credentialDialog.siteId!, id)} />}
    <Dialog open={mobileOpen} onOpenChange={setMobileOpen}>
      <DialogContent className="mobile-sidebar" initialFocus="content" aria-describedby={undefined}>
        <DialogTitle className="sr-only">空间导航</DialogTitle>
        <div className="mobile-sidebar-heading">
          <SiteBrand settings={settings} spaceName={status.user?.spaceName} />
          <DialogClose className="dialog-close" aria-label="关闭导航菜单"><X size={19} aria-hidden="true" /></DialogClose>
        </div>
        <div className="mobile-sidebar-content" ref={setMobileSidebarContent}>{sidebar()}</div>
      </DialogContent>
    </Dialog>
    <Dialog open={settingsVisible} onOpenChange={(open) => {
      if (!open && profileOpen) { profileRef.current?.close(); return; }
      if (!open && accountInfoOpen) { accountInfoRef.current?.close(); return; }
      if (!open && twoFactorOpen) { twoFactorRef.current?.close(); return; }
      if (!open && credentialSettingsOpen) { credentialSettingsRef.current?.close(); return; }
      if (!open && archivedSitesOpen) {
        returnToSettingsRef.current = "archive";
        setArchivedSitesOpen(false);
        return;
      }
      setSettingsOpen(open);
    }}>
      <DialogContent className={profileOpen ? "profile-dialog" : twoFactorOpen ? "two-factor-dialog" : accountInfoOpen ? "account-info-dialog" : credentialSettingsOpen ? "category-dialog credential-dialog" : archivedSitesOpen ? "archived-sites-dialog" : "settings-dialog"} initialFocus="content" onPointerDownOutside={(event) => { if (twoFactorOpen) event.preventDefault(); }} onInteractOutside={(event) => { if (twoFactorOpen) event.preventDefault(); }} entranceKey={profileOpen ? "profile" : accountInfoOpen ? "account" : twoFactorOpen ? "two-factor" : credentialSettingsOpen ? "credentials" : archivedSitesOpen ? "archive" : "settings"}>
        {profileOpen && status.user ? <ProfileSettings ref={profileRef} user={status.user} onClose={() => {
          returnToSettingsRef.current = "profile";
          setProfileOpen(false);
        }} onSave={(user) => { setStatus((value) => ({ ...value, user })); toast.success("空间资料已保存"); }} /> : accountInfoOpen && status.user ? <AccountInfoSettings ref={accountInfoRef} user={status.user} onClose={() => {
          returnToSettingsRef.current = "account";
          setAccountInfoOpen(false);
        }} onSave={(user) => { setStatus((value) => value.user?.id === user.id ? { ...value, user } : value); toast.success("账号信息已保存"); }} /> : twoFactorOpen && status.user ? <TwoFactorSettings ref={twoFactorRef} user={status.user} onClose={() => {
          returnToSettingsRef.current = "two-factor";
          setTwoFactorOpen(false);
        }} onUpdate={(user) => setStatus((value) => ({ ...value, user }))} /> : credentialSettingsOpen ? <CredentialSettings ref={credentialSettingsRef} autoFocus data={data} onSave={saveCredential} onDelete={deleteCredential} onClose={() => {
          returnToSettingsRef.current = "credentials";
          setCredentialSettingsOpen(false);
        }} /> : archivedSitesOpen ? <ArchivedSites sites={archivedSites} onRestore={(site) => changeSiteArchive(site, false)} /> : <>
        <DialogHeader title="空间设置" action={status.authenticated && status.user?.role === "admin" ? <Link href="/admin" className="settings-admin-link">系统管理</Link> : null} />
        <div className="settings-dialog-body">
          <div className="settings-status">
            <span className="settings-shield"><ShieldCheck size={25} strokeWidth={1.5} /></span>
            <div className="settings-status-copy"><strong>{locked ? "空间尚未解锁" : "私人空间已解锁"}</strong><p>{locked ? (status.initialized ? "登录后查看与编辑你的私人站点。" : "首次使用请前往 /admin 创建管理员账号与空间。") : "闲置 30 分钟后自动锁定，重启服务后需要重新解锁。"}</p></div>
            {canLock && <Tooltip content="锁定空间" side="bottom"><button type="button" className="settings-lock" aria-label="锁定空间" disabled={sessionAction !== null} onClick={() => void endSession("lock")}><LockKeyhole size={19} strokeWidth={1.6} /></button></Tooltip>}
          </div>
          <div className="settings-options">
            {status.user && <button ref={accountInfoTriggerRef} type="button" disabled={sessionAction !== null} onClick={() => setAccountInfoOpen(true)}><span><UserRound size={18} />编辑账号信息</span><span>{status.user.username}<ArrowUpRight size={15} /></span></button>}
            {status.user && <button ref={twoFactorTriggerRef} disabled={sessionAction !== null} onClick={() => setTwoFactorOpen(true)}><span><ShieldCheck size={18} />账号两步验证</span><span>{status.user.twoFactorEnabled ? "已开启" : "未开启"}<ArrowUpRight size={15} /></span></button>}
            {status.user && <button ref={credentialSettingsTriggerRef} type="button" disabled={sessionAction !== null} onClick={() => setCredentialSettingsOpen(true)}><span><KeyRound size={18} />账号凭据</span><span>{data.credentials.length} 份凭据<ArrowUpRight size={15} /></span></button>}
            {status.user && <button ref={profileTriggerRef} disabled={sessionAction !== null} onClick={() => setProfileOpen(true)}><span><SpaceIcon value={status.user.spaceIcon} size={18} />编辑空间资料</span><span>{status.user.spaceName}<ArrowUpRight size={15} /></span></button>}
            <button type="button" onClick={() => setAppearanceOpen(true)}><span><Palette size={18} />主题与动效</span><span>{palettes.find((option) => option.id === palette)?.name} · {dark ? "深色" : "浅色"}<ArrowUpRight size={15} /></span></button>
            {locked && <button onClick={() => setAuthOpen(true)}><span><LogIn size={18} />登录 / 注册空间</span><ArrowUpRight size={15} /></button>}
            {!locked && status.user && <button ref={archivedSitesTriggerRef} type="button" disabled={sessionAction !== null} onClick={() => setArchivedSitesOpen(true)}><span><Archive size={18} aria-hidden="true" />归档站点</span><span>{archivedSites.length} 个站点<ArrowUpRight size={15} aria-hidden="true" /></span></button>}
            {status.user && <button type="button" role="switch" aria-label="站点快速跳转" aria-describedby="quick-jump-hint" aria-checked={status.user.siteQuickJump} aria-busy={preferencesSaving} disabled={preferencesSaving || sessionAction !== null} onClick={() => void toggleQuickJump()}><span><MousePointer2 size={18} /><span className="setting-label"><strong>站点快速跳转</strong><small id="quick-jump-hint">点击直接在新标签页打开站点网址</small></span></span><span>{preferencesSaving ? "保存中…" : status.user.siteQuickJump ? "已开启" : "已关闭"}<span className="appearance-switch" aria-hidden="true"><span>{preferencesSaving ? <Loader2 size={12} className="spin" /> : status.user.siteQuickJump ? <Check size={12} /> : null}</span></span></span></button>}
            {!locked && status.authenticated && <button type="button" className="settings-logout" disabled={sessionAction !== null} aria-busy={sessionAction === "logout"} onClick={() => void endSession("logout")}><span><LogOut size={18} />{sessionAction === "logout" ? "正在退出…" : "退出登录"}</span>{sessionAction === "logout" && <Loader2 size={16} className="spin" aria-hidden="true" />}</button>}
          </div>
        </div>
        </>}
      </DialogContent>
    </Dialog>
    <Dialog open={appearanceOpen} onOpenChange={setAppearanceOpen}><DialogContent className="appearance-dialog"><DialogHeader title="主题与动效" description="用喜欢的配色，布置你的私人空间。" /><div className="appearance-dialog-body"><AppearanceSettings {...appearance} /></div></DialogContent></Dialog>
    <Notifications dark={dark} />
  </div>;
}
