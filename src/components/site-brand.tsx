/* eslint-disable @next/next/no-img-element */
import { cn } from "@/lib/utils";
import { Tooltip } from "@/components/ui/tooltip";
import { defaultSiteSettings, type SiteSettings } from "@/lib/site-settings";

export function SiteBrand({ settings, small = false, spaceName }: { settings: SiteSettings; small?: boolean; spaceName?: string }) {
  return <div className={cn("brand", small && "brand-small")}>
    {settings.icon ? <img className="brand-custom-icon" src={settings.icon} alt="" referrerPolicy="no-referrer" /> : <div className="brand-symbol" aria-hidden="true"><i /><i /><i /></div>}
    <div>{settings.title === defaultSiteSettings.title ? <strong>雾屿<span>Mist</span></strong> : <Tooltip content={settings.title} side="bottom"><strong className="brand-custom-title">{settings.title}</strong></Tooltip>}{!small && spaceName && <small className="brand-space-name" title={spaceName}>{spaceName}</small>}</div>
  </div>;
}

export function SiteRegistration({ settings, preview = false }: { settings: SiteSettings; preview?: boolean }) {
  if (!settings.registration) return null;
  return <footer className={cn("site-registration", preview && "registration-preview")} aria-label="网站备案信息">
    <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer" title={settings.registration}>{settings.registration}</a>
  </footer>;
}
