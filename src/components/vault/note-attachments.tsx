"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download, FileAudio, FileImage, FileText, FileVideo, Play, X } from "lucide-react";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { AttachmentPreviewDialog } from "@/components/ui/attachment-preview-dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { memoSize } from "@/lib/memo";
import { noteAttachmentMedia, type NoteAttachment } from "@/lib/notes";

type MediaKind = ReturnType<typeof noteAttachmentMedia>["kind"];
const mediaIcon = { audio: FileAudio, image: FileImage, video: FileVideo, file: FileText };
const nameSegmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

const previewSource = (href: string) => `${href}?preview=1`;

function shortName(name: string) {
  const characters = nameSegmenter ? Array.from(nameSegmenter.segment(name), ({ segment }) => segment) : Array.from(name);
  return characters.length > 15 ? `${characters.slice(0, 15).join("")}…` : name;
}

export function NoteAttachmentChip({ name, type = "", size, file, href, onRemove, removeDisabled, sortId, sortable, sorting }: {
  name: string; type?: string; size: number; file?: Blob; href?: string; onRemove?: () => void; removeDisabled?: boolean;
  sortId?: string; sortable?: boolean; sorting?: "source" | "target";
}) {
  const [local, setLocal] = useState<{ file: Blob; url: string; kind: MediaKind }>();
  const [failedThumbnail, setFailedThumbnail] = useState<string>();
  useEffect(() => {
    if (!file) return;
    let disposed = false; let objectUrl: string | undefined;
    function publish(blob: Blob, header?: Uint8Array) {
      if (disposed) return;
      const media = noteAttachmentMedia(name, type || blob.type, header);
      objectUrl = URL.createObjectURL(blob.type === media.type ? blob : blob.slice(0, blob.size, media.type));
      setLocal({ file: blob, url: objectUrl, kind: media.kind });
    }
    void file.slice(0, 32).arrayBuffer().then((header) => publish(file, new Uint8Array(header)), () => publish(file));
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [file, name, type]);
  const localSource = local?.file === file ? local : undefined;
  const kind = localSource?.kind ?? noteAttachmentMedia(name, type || file?.type).kind;
  const download = file ? localSource?.url : href;
  const source = file ? download : href && previewSource(href);
  const Icon = mediaIcon[kind];
  const hasThumbnail = source && source !== failedThumbnail && (kind === "image" || kind === "video");
  return <li data-attachment-sort-id={sortId} data-sorting={sorting}><Dialog>
    <Tooltip content={name}><DialogTrigger asChild>
      <button type="button" className="notes-file-preview" aria-label={`预览 ${name}`} disabled={!download}
        data-sortable={sortable || undefined} aria-keyshortcuts={sortable ? "ArrowLeft ArrowRight" : undefined}
        onDragStart={sortId ? (event) => event.preventDefault() : undefined} onContextMenu={sortable ? (event) => event.preventDefault() : undefined}>
        {hasThumbnail ? <span className="notes-file-thumbnail" aria-hidden="true">
          {kind === "image" ? /* eslint-disable-next-line @next/next/no-img-element -- authenticated or local attachment */
            <img src={source} alt="" draggable={sortId ? false : undefined} loading="lazy" onError={() => setFailedThumbnail(source)} /> : <>
              <video src={source} muted playsInline preload={onRemove ? "auto" : "metadata"} onError={() => setFailedThumbnail(source)} />
              <Play size={10} fill="currentColor" />
            </>}
        </span> : <Icon size={14} aria-hidden="true" />}
        <span className="notes-file-name">{shortName(name)}</span>
      </button>
    </DialogTrigger></Tooltip>
    {source && download && <AttachmentPreviewDialog name={name} kind={kind} source={source} download={download} size={size} />}
  </Dialog>
    {onRemove && <button type="button" className="notes-file-remove" aria-label={`移除 ${name}`} disabled={removeDisabled} onClick={onRemove}><X size={14} aria-hidden="true" /></button>}
  </li>;
}

const STAGE_LANDSCAPE_MAX = 1080;

function stageMediaSize(natural: { w: number; h: number }, frame: { w: number; h: number }) {
  if (natural.w <= 0 || natural.h <= 0 || frame.w <= 0 || frame.h <= 0) return null;
  const maxW = natural.w > natural.h ? Math.min(frame.w, STAGE_LANDSCAPE_MAX) : frame.w;
  const scale = Math.min(maxW / natural.w, frame.h / natural.h);
  const width = Math.min(Math.round(natural.w * scale), Math.floor(maxW));
  const height = Math.min(Math.round(natural.h * scale), Math.floor(frame.h));
  return width > 0 && height > 0 ? { width, height } : null;
}

function InlineNoteMedia({ file, kind, download, fillViewport = false }: { file: NoteAttachment; kind: "image" | "video"; download: string; fillViewport?: boolean }) {
  const [failed, setFailed] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [frame, setFrame] = useState<{ w: number; h: number } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const source = previewSource(download);
  const { name, size } = file;
  const rememberSize = useCallback((width: number, height: number) => {
    if (width > 0 && height > 0) setNatural((prev) => prev && prev.w === width && prev.h === height ? prev : { w: width, h: height });
  }, []);
  const bindImage = useCallback((node: HTMLImageElement | null) => {
    if (!fillViewport || !node) return;
    const read = () => rememberSize(node.naturalWidth, node.naturalHeight);
    read();
    node.addEventListener("load", read);
    return () => node.removeEventListener("load", read);
  }, [fillViewport, rememberSize]);
  const bindVideo = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    if (!fillViewport || !node) return;
    const read = () => rememberSize(node.videoWidth, node.videoHeight);
    read();
    node.addEventListener("loadedmetadata", read);
    return () => node.removeEventListener("loadedmetadata", read);
  }, [fillViewport, rememberSize]);
  useLayoutEffect(() => {
    if (!fillViewport) return;
    const node = frameRef.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      setFrame((prev) => prev && prev.w === rect.width && prev.h === rect.height ? prev : { w: rect.width, h: rect.height });
      const img = node.querySelector("img");
      const video = node.querySelector("video");
      if (img) rememberSize(img.naturalWidth, img.naturalHeight);
      if (video) rememberSize(video.videoWidth, video.videoHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [fillViewport, rememberSize]);
  const toggleStagePlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  }, []);
  const fitted = fillViewport && natural && frame ? stageMediaSize(natural, frame) : null;
  const orientation = natural ? (natural.w > natural.h ? "landscape" : "portrait") : undefined;
  const boxStyle = fitted ? { width: fitted.width, height: fitted.height, maxWidth: "none", maxHeight: "none" } : undefined;
  const mediaStyle = fitted ? { width: "100%", height: "100%", maxWidth: "none", maxHeight: "none" } : undefined;
  const frameProps = { ref: frameRef, className: fillViewport ? "note-inline-media note-inline-media-stage" : "note-inline-media", "data-orientation": orientation, "data-fitted": fitted ? "" : undefined };
  if (failed) return <div {...frameProps}><p className="note-inline-media-fallback" role="status">无法加载预览，<a href={download} download={name}>下载附件</a>后查看。</p></div>;
  if (fillViewport && kind === "video") return <div {...frameProps}>
    <div className="note-inline-video" style={boxStyle}>
      <button type="button" className="note-inline-video-hit" aria-label={`播放或暂停 ${name}`} onClick={toggleStagePlayback} />
      <video ref={bindVideo} src={source} aria-label={name} controls playsInline preload="metadata" style={mediaStyle} onLoadedMetadata={(event) => rememberSize(event.currentTarget.videoWidth, event.currentTarget.videoHeight)} onError={() => setFailed(true)} />
      <Tooltip content={`${name}（${memoSize(size)}）`} side="bottom">
        <a className="note-inline-video-download" href={download} download={name}><Download size={13} aria-hidden="true" />下载</a>
      </Tooltip>
    </div>
  </div>;
  return <div {...frameProps}>
    <Dialog onOpenChange={(open) => { if (open) videoRef.current?.pause(); }}>
        {kind === "video" ? <div className="note-inline-video" style={boxStyle}>
          <DialogTrigger asChild>
            <button type="button" className="note-inline-video-preview" aria-label={`预览视频 ${name}`} />
          </DialogTrigger>
          <video ref={bindVideo} src={source} aria-label={name} controls playsInline preload="metadata" style={mediaStyle} onLoadedMetadata={(event) => rememberSize(event.currentTarget.videoWidth, event.currentTarget.videoHeight)} onError={() => setFailed(true)} />
        </div> : <DialogTrigger asChild>
          <button type="button" className="note-inline-image" style={boxStyle} aria-label={`查看大图 ${name}`}>
            {/* eslint-disable-next-line @next/next/no-img-element -- authenticated attachment */}
            <img ref={bindImage} src={source} alt={name} style={mediaStyle} loading="lazy" onLoad={(event) => rememberSize(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)} onError={() => setFailed(true)} />
          </button>
        </DialogTrigger>}
        <AttachmentPreviewDialog name={name} kind={kind} source={source} download={download} size={size} />
      </Dialog>
  </div>;
}

export function NoteAttachmentList({ files, href, hrefs, standaloneMedia = false, fillViewport = false }: {
  files: NoteAttachment[]; href?: (id: number) => string; hrefs?: Record<number, string>; standaloneMedia?: boolean; fillViewport?: boolean;
}) {
  const linkFor = (id: number) => hrefs?.[id] ?? href?.(id);
  if (standaloneMedia && files.length === 1) {
    const [file] = files;
    const { kind } = noteAttachmentMedia(file.name, file.type);
    if (kind === "image" || kind === "video") {
      const download = linkFor(file.id);
      if (!download) return null;
      return <InlineNoteMedia key={download} file={file} kind={kind} download={download} fillViewport={fillViewport} />;
    }
  }
  return <ul className="notes-files">{files.map((file) => <NoteAttachmentChip key={file.id} name={file.name} type={file.type} size={file.size} href={linkFor(file.id)} />)}</ul>;
}
