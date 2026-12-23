"use client";

import { useEffect, useRef, useState } from "react";
import { Archive, ArchiveRestore, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { DialogHeader } from "@/components/ui/dialog";
import { Tooltip } from "@/components/ui/tooltip";
import type { Site } from "@/lib/types";
import { SiteIcon } from "./site-icon";

export function ArchivedSites({ sites, onRestore }: { sites: Site[]; onRestore: (site: Site) => Promise<void> }) {
  const [restoringId, setRestoringId] = useState<number | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const restoreTrigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => { contentRef.current?.focus(); }, []);
  useEffect(() => {
    const trigger = restoreTrigger.current;
    if (!trigger || trigger.isConnected) return;
    restoreTrigger.current = null;
    if (document.activeElement === document.body) {
      const content = contentRef.current;
      (content?.querySelector("button") ?? content)?.focus({ preventScroll: true });
    }
  }, [sites]);

  async function restore(site: Site, trigger: HTMLButtonElement) {
    if (restoringId !== null) return;
    restoreTrigger.current = trigger;
    setRestoringId(site.id);
    try { await onRestore(site); }
    catch (error) { toast.error(error instanceof Error ? error.message : "取消归档失败，请重试"); }
    finally { setRestoringId(null); }
  }

  return <>
    <DialogHeader title="归档站点" description="恢复后，站点会回到原分类，不会自动公开或置顶。" />
    <div className="archived-sites-content" ref={contentRef} tabIndex={-1}>
      {sites.length ? <ul className="archived-sites-grid" aria-label="归档站点列表">
        {sites.map((site) => <li className="archived-site" key={site.id}>
          <SiteIcon site={site} />
          <Tooltip content={site.name} overflowOnly><span className="archived-site-name">{site.name}</span></Tooltip>
          <Tooltip content="取消归档"><button type="button" className="archived-site-restore" aria-label={`取消归档 ${site.name}`} aria-disabled={restoringId !== null} aria-busy={restoringId === site.id} onClick={(event) => void restore(site, event.currentTarget)}>
            {restoringId === site.id ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <ArchiveRestore size={16} aria-hidden="true" />}
          </button></Tooltip>
        </li>)}
      </ul> : <div className="archived-sites-empty" role="status">
        <Archive size={27} strokeWidth={1.5} aria-hidden="true" />
        <strong>还没有归档站点</strong>
        <p>可点击站点详情里的归档图标。</p>
      </div>}
    </div>
  </>;
}
