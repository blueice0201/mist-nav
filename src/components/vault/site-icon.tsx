"use client";
/* Site icons load directly from the target host. No third-party favicon service learns the collection. */
/* eslint-disable @next/next/no-img-element */
import { useState } from "react";
import { Layers, Triangle, Github, Cloud, Command, Music2, Globe2, Sparkles } from "lucide-react";
import type { Site } from "@/lib/types";
import { cn } from "@/lib/utils";

export function SiteIcon({ site, large = false }: { site: Site; large?: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  let origin = "";
  try { origin = new URL(site.links[0]).origin; } catch { /* fallback */ }
  const icons = { github: Github, vercel: Triangle, cloudflare: Cloud, linear: Layers, raycast: Command, spotify: Music2, "are-na": Sparkles };
  const builtInKey = String(site.id);
  const Icon = icons[builtInKey as keyof typeof icons];
  return <span className={cn("site-icon", large && "site-icon-large")} aria-hidden="true">
    {builtInKey === "figma" ? <span className="figma-symbol" aria-hidden="true"><i /><i /><i /><i /><i /></span> : builtInKey === "notion" ? <span className="notion-symbol">N</span> : Icon ? <Icon size={large ? 29 : 23} strokeWidth={1.8} fill={builtInKey === "vercel" ? "currentColor" : "none"} /> : origin && failedUrl !== origin ? <img src={`${origin}/favicon.ico`} width={large ? 30 : 25} height={large ? 30 : 25} alt="" referrerPolicy="no-referrer" loading="lazy" onError={() => setFailedUrl(origin)} /> : <span className="fallback-letter">{site.name.trim()[0] || <Globe2 size={23} />}</span>}
  </span>;
}
