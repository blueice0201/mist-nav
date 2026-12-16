"use client";

import { useState } from "react";
import { Download, ImageOff, Maximize, Minimize } from "lucide-react";
import { DialogContent, DialogHeader } from "@/components/ui/dialog";
import { ZoomablePreviewImage } from "@/components/ui/zoomable-preview-image";
import { ZoomablePreviewVideo } from "@/components/ui/zoomable-preview-video";
import { memoSize } from "@/lib/memo";

type PreviewKind = "image" | "video" | "audio" | "file";

type AttachmentPreviewProps = {
  name: string;
  kind: PreviewKind;
  source: string;
  download: string;
  size: number;
  downloadOnlyAudio?: boolean;
};

export function AttachmentFileIcon({ audio = false }: { audio?: boolean }) {
  return <svg className="attachment-file-icon" width="44" height="56" viewBox="0 0 56 68" fill="none" aria-hidden="true" data-kind={audio ? "audio" : "file"}>
    <path d="M10 3h23l13 13v44a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5Z" fill="currentColor" fillOpacity=".08" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    <path d="M33 3v10a3 3 0 0 0 3 3h10" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    {audio ? <g stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 46V31l15-4v15M21 35l15-4" /><ellipse cx="17" cy="47" rx="4" ry="3" fill="currentColor" fillOpacity=".2" /><ellipse cx="32" cy="43" rx="4" ry="3" fill="currentColor" fillOpacity=".2" /></g> : <g stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M15 31h21M15 39h21M15 47h13" /></g>}
  </svg>;
}

function PreviewMedia({ kind, source, name, downloadOnlyAudio }: Pick<AttachmentPreviewProps, "kind" | "source" | "name" | "downloadOnlyAudio">) {
  const [failed, setFailed] = useState(false);
  const onError = () => setFailed(true);
  if (failed || kind === "file") {
    return <div className="attachment-preview-message" role={failed ? "status" : undefined}>
      {failed && kind === "image" ? <ImageOff size={32} aria-hidden="true" /> : <AttachmentFileIcon audio={kind === "audio" || downloadOnlyAudio} />}
      <p>{failed ? "无法加载预览，可下载附件后查看。" : downloadOnlyAudio ? "音频附件，可下载后收听。" : "此附件暂不支持在线预览，可以下载后查看。"}</p>
    </div>;
  }
  if (kind === "image") {
    return <ZoomablePreviewImage source={source} name={name} onError={onError} />;
  }
  if (kind === "video") return <ZoomablePreviewVideo source={source} name={name} onError={onError} />;
  return <audio className="attachment-preview-audio" src={source} aria-label={name} controls preload="metadata" onError={onError} />;
}

/** Shared preview using the memo layout. The caller supplies the Dialog root and trigger. */
export function AttachmentPreviewDialog({ name, kind, source, download, size, downloadOnlyAudio }: AttachmentPreviewProps) {
  const [expanded, setExpanded] = useState(false);
  const canFullscreen = kind === "image" || kind === "video";
  const fullscreen = canFullscreen && expanded;
  const fullscreenLabel = fullscreen ? "退出全屏" : "全屏预览";
  const FullscreenIcon = fullscreen ? Minimize : Maximize;
  return <DialogContent className="attachment-preview-dialog" data-kind={kind} data-fullscreen={fullscreen || undefined}
    initialFocus="content" onCloseAutoFocus={() => setExpanded(false)} onEscapeKeyDown={(event) => {
      if (!fullscreen) return;
      event.preventDefault();
      setExpanded(false);
    }}>
    <DialogHeader title={name} action={canFullscreen && <button type="button" className="attachment-preview-fullscreen"
      aria-label={fullscreenLabel} title={fullscreenLabel} onClick={() => setExpanded(!fullscreen)}><FullscreenIcon size={17} aria-hidden="true" /></button>} />
    <div className="attachment-preview-stage">
      <PreviewMedia key={`${kind}:${source}`} kind={kind} source={source} name={name} downloadOnlyAudio={downloadOnlyAudio} />
      <div className="attachment-preview-actions">
        <span>{memoSize(size)}</span>
        <a href={download} download={name}><Download size={13} aria-hidden="true" />下载附件</a>
      </div>
    </div>
  </DialogContent>;
}
