"use client";
import * as Popover from "@radix-ui/react-popover";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, type Dispatch, type KeyboardEvent, type MouseEvent, type PointerEvent, type SetStateAction } from "react";
import { Info, KeyRound, Link2, LockKeyhole, LockKeyholeOpen, MousePointer2, Pin, PinOff, ShieldCheck } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, domainOf } from "@/lib/utils";
import { MAX_PINNED_SITES } from "@/lib/sites";
import type { Category, Credential, Site } from "@/lib/types";
import { MonitorStatus } from "./monitor-status";
import { SiteIcon } from "./site-icon";
import { CategoryIcon } from "./category-icon";
import { CompactSiteTags } from "./site-tags";

type SiteCardProps = {
  site: Site; credential?: Credential; category?: Category; list: boolean; showPin: boolean; quickJump: boolean; readOnly?: boolean; accessUnlocked?: boolean;
  activeMenuId: string | null; setActiveMenuId: Dispatch<SetStateAction<string | null>>;
  onOpen: () => void; onInspect: () => void; onPin: () => void; onCredential: () => void; onVisit: (url: string, event: { preventDefault(): void }) => void;
};

const mobileCardQuery = "(max-width: 760px)";
const holdDuration = 500;
const holdSlop = 10;

export function SiteCard({ site, credential, category, list, showPin, quickJump, readOnly = false, accessUnlocked = false, activeMenuId, setActiveMenuId, onOpen, onInspect, onPin, onCredential, onVisit }: SiteCardProps) {
  const primaryLink = site.links[0];
  const domain = list && primaryLink ? domainOf(primaryLink) : "";
  const categoryName = readOnly ? "公开" : category?.name || "未分类";
  // A pinned site can appear in two places, so identify the card instance, not the site.
  const cardId = useId();
  const descriptionId = `${cardId}-description`;
  const actionsOpen = activeMenuId === cardId;
  const setActionsOpen = useCallback((open: boolean) => {
    setActiveMenuId((current) => open ? cardId : current === cardId ? null : current);
  }, [cardId, setActiveMenuId]);
  const cardRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const firstActionRef = useRef<HTMLButtonElement>(null);
  const hold = useRef<{ id: number; x: number; y: number; timer: number } | null>(null);
  const suppressClick = useRef(false);

  // Play the entrance animation once, only on first mount. Scroll-time re-renders reuse the
  // same DOM node, so they must not restart it (which looked like "empty, then load in").
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    el.setAttribute("data-entering", "");
    // Cover the largest stagger delay (315ms) plus the 580ms animation.
    const timer = window.setTimeout(() => el.removeAttribute("data-entering"), 1000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => () => window.clearTimeout(hold.current?.timer), []);
  useEffect(() => {
    if (!actionsOpen) return;
    const media = window.matchMedia(mobileCardQuery);
    const closeAtDesktop = () => { if (!media.matches) setActionsOpen(false); };
    const closeOutside = (event: Event) => {
      if (!(event.target instanceof Node && menuRef.current?.contains(event.target))) setActionsOpen(false);
    };
    closeAtDesktop();
    media.addEventListener("change", closeAtDesktop);
    // Touch outside dismissal must happen on press, not wait for a click after a long press.
    document.addEventListener("pointerdown", closeOutside, true);
    window.addEventListener("scroll", closeOutside, true);
    return () => {
      media.removeEventListener("change", closeAtDesktop);
      document.removeEventListener("pointerdown", closeOutside, true);
      window.removeEventListener("scroll", closeOutside, true);
    };
  }, [actionsOpen, setActionsOpen]);

  function cancelHold(event: PointerEvent) {
    if (hold.current?.id !== event.pointerId) return;
    window.clearTimeout(hold.current.timer);
    hold.current = null;
  }

  const cardActions = {
    onPointerDown(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      // A fresh press should work normally even when the browser emitted no click after the hold.
      suppressClick.current = false;
      if (actionsOpen || !window.matchMedia(mobileCardQuery).matches) return;
      hold.current = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        timer: window.setTimeout(() => {
          hold.current = null;
          if (!window.matchMedia(mobileCardQuery).matches) return;
          suppressClick.current = true;
          setActionsOpen(true);
        }, holdDuration),
      };
    },
    onPointerMove(event: PointerEvent) {
      const start = hold.current;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > holdSlop) cancelHold(event);
    },
    onPointerUp: cancelHold,
    onPointerCancel: cancelHold,
    onPointerLeave: cancelHold,
    onContextMenu(event: MouseEvent) {
      if (window.matchMedia(mobileCardQuery).matches) event.preventDefault();
    },
    onClickCapture(event: MouseEvent) {
      if (!suppressClick.current || event.detail === 0) return;
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
      firstActionRef.current?.focus({ preventScroll: true });
    },
    onKeyDown(event: KeyboardEvent) {
      if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && window.matchMedia(mobileCardQuery).matches) {
        event.preventDefault();
        setActionsOpen(true);
      }
    },
  };

  function openPrimary(event: MouseEvent<HTMLButtonElement>) {
    if (!primaryLink || (event.button !== 0 && event.button !== 1)) return;
    if (event.button === 1) event.preventDefault();
    onVisit(primaryLink, event);
  }

  const accessMark = site.hasAccessPassword ? <Tooltip content={accessUnlocked ? "已验证访问密码" : "打开前需要访问密码"}><span className="link-count site-access-mark" aria-label={accessUnlocked ? "已验证访问密码" : "已设置访问密码"}>{accessUnlocked ? <LockKeyholeOpen size={list ? 10 : 11} /> : <LockKeyhole size={list ? 10 : 11} />}</span></Tooltip> : null;
  const mainContent = <>
    <span className="site-card-head">
      <SiteIcon site={site} />
      <span className="site-card-copy">
        <span className="site-card-title">
          <Tooltip content={site.name} overflowOnly><span className="site-name">{site.name}</span></Tooltip>
          {site.links.length > 1 && <Tooltip content={`${site.links.length} 个网址入口`}><span className="link-count"><Link2 size={10} />{site.links.length}</span></Tooltip>}
          {list && accessMark}
        </span>
        <span className="site-card-meta">
          <span className="category-tag" title={categoryName}>
            <CategoryIcon icon={readOnly ? "globe" : category?.icon} size={12} />
            <span>{categoryName}</span>
          </span>
          {site.tags.length > 0 && <CompactSiteTags tags={site.tags} />}
        </span>
        {domain && <span className="site-domain" title={domain}>{domain}</span>}
      </span>
    </span>
  </>;
  const hasSiteLogin = Boolean(site.loginUsername || site.hasLoginPassword);
  const savedLogin = Boolean(credential || hasSiteLogin);
  const credentialButton = !readOnly && (savedLogin || site.hasTotp) && <>
    {savedLogin && <Tooltip content={hasSiteLogin || !credential ? "已保存登录信息" : "已保存账号凭据"}><button type="button" aria-label={hasSiteLogin || !credential ? `查看 ${site.name}登录信息` : `查看 ${site.name}账号凭据`} onClick={hasSiteLogin || !credential ? onOpen : onCredential}><KeyRound size={list ? 13 : 11} /></button></Tooltip>}
    {site.hasTotp && <Tooltip content="已保存站点验证器"><button type="button" aria-label={`查看 ${site.name}站点验证器`} onClick={onOpen}><ShieldCheck size={list ? 13 : 11} /></button></Tooltip>}
  </>;

  return <Popover.Root open={actionsOpen} onOpenChange={setActionsOpen}>
    <Popover.Anchor asChild>
      <article ref={cardRef} {...cardActions} className={cn("site-card", list ? "site-card-list" : "site-card-grid", quickJump && "site-card-quick")}>
        <span hidden id={descriptionId}>{[readOnly ? categoryName : `分类：${categoryName}`, domain, site.tags.length > 0 ? `标签：${site.tags.join("、")}` : ""].filter(Boolean).join("；")}</span>
        {quickJump && primaryLink ? <button type="button" className="site-card-main" aria-label={`打开 ${site.name}（新标签页）`} aria-describedby={descriptionId} onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }} onClick={openPrimary} onAuxClick={openPrimary}>{mainContent}</button> : <button type="button" className="site-card-main" onClick={onOpen} aria-label={`查看 ${site.name}`} aria-describedby={descriptionId}>{mainContent}</button>}
        {!list && <div className="site-card-status"><MonitorStatus {...site} compact /></div>}
        {(showPin || quickJump) && <div className="card-hover-actions">
          {quickJump && <Tooltip content="站点信息"><button type="button" className="site-info-button" aria-label={`查看 ${site.name} 站点信息`} onClick={onInspect}><Info size={14} /></button></Tooltip>}
          {showPin && <Tooltip content={site.pinned ? "取消置顶" : `置顶站点（最多 ${MAX_PINNED_SITES} 个）`}><button type="button" aria-label={site.pinned ? `取消置顶 ${site.name}` : `置顶 ${site.name}`} aria-pressed={site.pinned} className={cn(site.pinned && "is-pinned")} onClick={onPin}>
            <Pin size={14} fill={site.pinned ? "currentColor" : "none"} />
          </button></Tooltip>}
        </div>}
        {list ? <>
          <Tooltip content={site.description || "暂无描述"} overflowOnly>
            {quickJump && primaryLink ? <button type="button" className="site-description" tabIndex={-1} onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }} onClick={openPrimary} onAuxClick={openPrimary}>{site.description || "暂无描述"}</button> : <button type="button" className="site-description" tabIndex={-1} onClick={onOpen}>{site.description || "暂无描述"}</button>}
          </Tooltip>
          <div className="site-card-footer">
            <div className="credential-indicators"><MonitorStatus {...site} />{!readOnly && <span className="site-click-count" title={`点击 ${site.clickCount} 次`} aria-label={`点击 ${site.clickCount} 次`}><MousePointer2 size={11} /><span>{new Intl.NumberFormat("zh-CN", { notation: "compact" }).format(site.clickCount)}</span></span>}{credentialButton}</div>
          </div>
        </> : (accessMark || credentialButton) && <div className="grid-credential credential-indicators">{accessMark}{credentialButton}</div>}
      </article>
    </Popover.Anchor>
    <Popover.Portal>
      <Popover.Content ref={menuRef} className="mobile-site-tools-menu mobile-site-card-menu" aria-label={`${site.name}站点操作`} align="start" sideOffset={5} collisionPadding={12}
        onFocusOutside={(event) => {
          // Touch release can focus the card before its synthesized click is suppressed.
          if (suppressClick.current && cardRef.current?.contains(event.detail.originalEvent.target as Node)) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          setActionsOpen(false);
          cardRef.current?.querySelector<HTMLElement>(".site-card-main")?.focus({ preventScroll: true });
        }}>
        <div className="mobile-site-tools-items">
          <button ref={firstActionRef} type="button" onClick={() => { setActionsOpen(false); onInspect(); }}>
            <Info size={14} aria-hidden="true" /><span>详情</span>
          </button>
          {!readOnly && <button type="button" onClick={() => { setActionsOpen(false); onPin(); }}>
            {site.pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}
            <span>{site.pinned ? "取消置顶" : "置顶"}</span>
          </button>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
