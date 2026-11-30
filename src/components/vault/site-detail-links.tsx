"use client";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import Image from "next/image";
import { ArrowUpRight, CircleAlert, Link2, Loader2, QrCode, X } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";

export function SiteDetailLinks({ links, qrId, activeIndex, pinned, onPreview, onPreviewEnd, onToggleQr, onVisit }: {
  links: string[];
  qrId: string;
  activeIndex: number | null;
  pinned: boolean;
  onPreview: (index: number) => void;
  onPreviewEnd: (index: number) => void;
  onToggleQr: (index: number, trigger: HTMLButtonElement) => void;
  onVisit: (url: string, event: { preventDefault(): void }) => void;
}) {
  return <section className="detail-section">
    <div className="detail-section-heading"><h3><Link2 size={15} aria-hidden="true" />网址入口</h3><span>{links.length} 个</span></div>
    {!links.length ? <p className="field-help">暂无网址</p> : <ul className="detail-links" aria-label="网址列表">
      {links.map((url, index) => {
        const label = `网址 ${index + 1}`;
        const showQr = activeIndex === index;
        const qrLabel = `${showQr && pinned ? "收起" : "显示"}${label}的二维码`;
        const openLink = (event: MouseEvent<HTMLButtonElement>) => {
          if (event.button !== 0 && event.button !== 1) return;
          if (event.button === 1) event.preventDefault();
          onVisit(url, event);
        };
        return <li className="detail-link-row" key={`${index}-${url}`}>
          <Tooltip content={url}>
            <button type="button" className="detail-link-open" aria-label={`打开${label}（新标签页）：${url}`}
              onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }} onClick={openLink} onAuxClick={openLink}>
              <span><strong>{label}</strong><small>{url}</small></span><ArrowUpRight size={17} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip content={qrLabel}>
            <button type="button" className="detail-link-qr-toggle" aria-label={qrLabel} aria-expanded={showQr} aria-controls={showQr ? qrId : undefined}
              onPointerEnter={(event) => { if (event.pointerType === "mouse") onPreview(index); }}
              onPointerLeave={(event) => { if (event.pointerType === "mouse") onPreviewEnd(index); }}
              onClick={(event) => onToggleQr(index, event.currentTarget)}><QrCode size={17} aria-hidden="true" /></button>
          </Tooltip>
        </li>;
      })}
    </ul>}
  </section>;
}

export function SiteLinkQr({ id, url, index, pinned, onClose }: { id: string; url: string; index: number; pinned: boolean; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>();
  const panelRef = useRef<HTMLElement>(null);
  const label = `网址 ${index + 1}`;

  useEffect(() => {
    let active = true;
    import("qrcode").then(({ toString }) => toString(url, { type: "svg", margin: 4, errorCorrectionLevel: "M", color: { dark: "#101418", light: "#00000000" } }))
      .then((svg) => { if (active) setSrc(`data:image/svg+xml,${encodeURIComponent(svg)}`); })
      .catch(() => { if (active) setSrc(null); });
    return () => { active = false; };
  }, [url]);

  useEffect(() => {
    if (!pinned) return;
    panelRef.current?.focus({ preventScroll: true });
    panelRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pinned]);

  return <section ref={panelRef} id={id} className="detail-link-qr" aria-label={`${label}二维码`} tabIndex={-1}>
    <div className="detail-link-qr-frame">
      {src ? <>
        <Image src={src} width={200} height={200} alt={`${label}的二维码`} loading="eager" unoptimized />
        <span className="detail-link-qr-scan" aria-hidden="true" />
      </> : src === null ? <CircleAlert size={22} aria-hidden="true" /> : <Loader2 size={20} className="spin" aria-hidden="true" />}
      {pinned && <button type="button" className="detail-link-qr-close" aria-label="收起二维码" onClick={onClose}><X size={13} aria-hidden="true" /></button>}
    </div>
    <span className="sr-only" role="status">{src ? `${label}的二维码已生成` : src === null ? "二维码生成失败" : "正在生成二维码…"}</span>
  </section>;
}
