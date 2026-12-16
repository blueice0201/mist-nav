"use client";

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent, type Ref, type PointerEvent as ReactPointerEvent, type TouchEvent as ReactTouchEvent } from "react";
import { createPortal } from "react-dom";
import { FileVideo, ImageOff, Loader2, Minus, Paperclip, Play, Save, StickyNote, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { writeNote } from "@/lib/notes-client";
import { noteBodyPresent, noteFileError, type NoteDraftAttachment } from "@/lib/notes";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { AttachmentFileIcon, AttachmentPreviewDialog } from "@/components/ui/attachment-preview-dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { MEMO_ATTACHMENT_LIMIT, MEMO_FILE_LIMIT, MEMO_TEXT_LIMIT, memoAttachmentId, memoFileError, memoMedia, memoMimeType, memoSize, type CloudMemo, type MemoAttachment } from "@/lib/memo";
import { readLocalAttachments, readMemoCookie, writeLocalAttachments, writeMemoCookie, type LocalAttachment } from "@/lib/memo-local";
import { moveAttachment, useAttachmentSort } from "./use-attachment-sort";

type Attachment = MemoAttachment & { file?: Blob };
type Draft = { text: string; attachments: Attachment[] };
type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Pinch = { distance: number; size: Size; anchor: Point };
export type MemoHandle = { save: () => Promise<void> };
const attachmentId = (item: Attachment) => String(item.id);
const attachmentUrl = (id: MemoAttachment["id"]) => `/api/memo/attachments/${id}`;
const message = (error: unknown) => error instanceof Error ? error.message : "备忘录保存失败，请重试";
const motionEnabled = () => !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function clampMemoPosition(point: Point, size: Size): Point {
  return {
    x: Math.max(8, Math.min(point.x, window.innerWidth - size.width - 8)),
    y: Math.max(8, Math.min(point.y, window.innerHeight - size.height - 8)),
  };
}

function readStoredFrame(key: string): { position: Point; size: Size } | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { position?: Point; size?: Size };
    const position = parsed.position;
    const size = parsed.size;
    if (!position || !size) return null;
    if (![position.x, position.y, size.width, size.height].every((value) => typeof value === "number" && Number.isFinite(value))) return null;
    return { position: { x: position.x, y: position.y }, size: { width: size.width, height: size.height } };
  } catch {
    return null;
  }
}
function writeStoredFrame(key: string, frame: { position: Point; size: Size }) {
  try { localStorage.setItem(key, JSON.stringify(frame)); } catch { /* Window geometry is optional when browser storage is unavailable. */ }
}

const DROP_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "heic", "heif", "svg", "tif", "tiff",
  "pdf", "txt", "md", "markdown", "csv", "json", "xml", "html", "htm", "rtf", "log", "yaml", "yml",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "epub",
  "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz",
  "mp3", "wav", "m4a", "aac", "ogg", "flac", "opus", "aiff", "wma",
  "mp4", "m4v", "mov", "webm", "ogv",
]);
const DROP_TYPES = [
  "image/", "audio/", "video/", "text/",
  "application/pdf", "application/json", "application/xml", "application/rtf", "application/epub+zip",
  "application/zip", "application/x-zip-compressed", "application/x-rar-compressed", "application/x-7z-compressed",
  "application/gzip", "application/x-tar", "application/msword",
  "application/vnd.openxmlformats-officedocument.", "application/vnd.ms-", "application/vnd.oasis.opendocument.",
];
const DROP_HINT = "图片、文档、音视频或压缩包";
function dropTypeAllowed(file: File) {
  const extension = /\.([^.\\/]+)$/.exec(file.name)?.[1].toLowerCase();
  if (extension && DROP_EXTENSIONS.has(extension)) return true;
  const type = file.type.toLowerCase();
  return !!type && DROP_TYPES.some((prefix) => type.startsWith(prefix));
}
function clipboardImageName(type: string) {
  const extension = ({ "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/bmp": "bmp" } as Record<string, string>)[type];
  const now = new Date(); const pad = (value: number) => String(value).padStart(2, "0");
  return `粘贴图片-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.${extension ?? "png"}`;
}

async function cloudRequest(options?: RequestInit): Promise<CloudMemo> {
  const response = await fetch("/api/memo", { ...options, cache: "no-store" });
  const result = await response.json();
  if (response.status === 401) window.dispatchEvent(new Event("mist:locked"));
  if (!response.ok) throw new Error(result.error || "云端同步失败，请重试");
  return result;
}

function AttachmentItem({ item, onRemove, sortable, sorting }: {
  item: Attachment; onRemove: () => void; sortable: boolean; sorting?: "source" | "target";
}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const [localSource, setLocalSource] = useState<{ file: Blob; url: string; type: string } | null>(null);
  const [thumbnail, setThumbnail] = useState<{ url: string; image: string } | null>(null);
  useEffect(() => {
    const file = item.file; if (!file) return;
    let disposed = false; let objectUrl: string | undefined;
    function publish(type: string) {
      if (disposed) return;
      objectUrl = URL.createObjectURL(file!.type === type ? file! : file!.slice(0, file!.size, type));
      setLocalSource({ file: file!, url: objectUrl, type });
    }
    // Keep the URL's lifetime tied to the mounted effect, including Strict Mode replays.
    void file.slice(0, 32).arrayBuffer().then(
      (header) => publish(memoMimeType(item.type || file.type, item.name, new Uint8Array(header))),
      () => publish(memoMimeType(item.type || file.type, item.name)),
    );
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [item.file, item.name, item.type]);
  const local = localSource?.file === item.file ? localSource : null;
  const url = item.file ? local?.url : attachmentUrl(item.id);
  const kind = memoMedia(local?.type ?? item.type, item.name);
  const audio = kind === "file" && ((local?.type ?? item.type).toLowerCase().startsWith("audio/") || /\.(mp3|wav|m4a|aac|ogg|flac|opus|aiff?|wma)$/i.test(item.name));
  const failed = !!url && failedUrl === url;
  function captureFrame(video: HTMLVideoElement) {
    video.pause();
    if (!url || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
    try {
      const scale = Math.min(320 / video.videoWidth, 320 / video.videoHeight, 1);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale)); canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const drawing = canvas.getContext("2d"); if (!drawing) return;
      drawing.drawImage(video, 0, 0, canvas.width, canvas.height);
      setThumbnail({ url, image: canvas.toDataURL("image/jpeg", .75) });
    } catch { /* Keep the paused first frame when canvas capture is unavailable. */ }
  }
  return <Dialog>
    <Tooltip content={`${item.name} · ${memoSize(item.size)}`}><div className={`memo-attachment${kind === "image" || kind === "video" ? " memo-attachment-media" : ""}`} data-attachment-sort-id={item.id} data-sorting={sorting}>
      <DialogTrigger asChild><button type="button" className="memo-attachment-preview" aria-label={`预览 ${item.name}`} disabled={!url}
        data-sortable={sortable || undefined} aria-keyshortcuts={sortable ? "ArrowLeft ArrowRight" : undefined}
        onDragStart={(event) => event.preventDefault()} onContextMenu={sortable ? (event) => event.preventDefault() : undefined}>
        {!url ? <Loader2 size={18} className="spin" /> : kind === "image" && !failed ? /* eslint-disable-next-line @next/next/no-img-element */
          <img src={url} alt={item.name} draggable={false} loading="lazy" onError={() => setFailedUrl(url)} /> : kind === "video" && !failed ? <>
            {thumbnail?.url === url ? /* eslint-disable-next-line @next/next/no-img-element */
              <img src={thumbnail.image} alt={`${item.name} 视频首帧缩略图`} draggable={false} /> : <video src={url} muted playsInline preload="auto" onLoadedData={(event) => captureFrame(event.currentTarget)} onSeeked={(event) => captureFrame(event.currentTarget)} onError={() => setFailedUrl(url)} />}
            <span className="memo-video-play"><Play size={12} fill="currentColor" /></span>
          </> : kind === "image" ? <ImageOff size={18} strokeWidth={1.4} /> : kind === "video" ? <FileVideo size={18} strokeWidth={1.4} /> : <AttachmentFileIcon audio={audio} />}
      </button></DialogTrigger>
      <button type="button" className="memo-attachment-remove" aria-label={`移除 ${item.name}`} onClick={onRemove}><Trash2 size={13} /></button>
    </div></Tooltip>
    {url && <AttachmentPreviewDialog name={item.name} kind={kind} source={url} download={url} size={item.size}
      downloadOnlyAudio={audio} />}
  </Dialog>;
}

export function Memo({ userId, onLogin, ref, locking = false, onNoteSaved }: { userId?: number; onLogin: () => void; ref?: Ref<MemoHandle>; locking?: boolean; onNoteSaved?: () => void }) {
  const [draft, setDraft] = useState<Draft>({ text: "", attachments: [] });
  const [savedDraft, setSavedDraft] = useState(draft);
  const latest = useRef(draft); const saved = useRef(draft);
  const storedLocal = useRef<Attachment[] | null>(null);
  const [ready, setReady] = useState(false); const [synced, setSynced] = useState(false);
  const syncRef = useRef(false); const revision = useRef(0); const cloudIds = useRef(new Map<MemoAttachment["id"], number>());
  const [copying, setCopying] = useState(false);
  const [saving, setSaving] = useState(false); const [transferring, setTransferring] = useState(false);
  const [error, setError] = useState(""); const [minimized, setMinimized] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const [preparingLock, setPreparingLock] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const busy = transferring || preparingLock || locking;
  const [position, setPosition] = useState<Point | null>(null); const [dragging, setDragging] = useState(false);
  const [size, setSize] = useState<Size | null>(null);
  const expandedFrame = useRef<{ position: Point; size: Size } | null>(null);
  const resizeDrag = useRef<{ pointer: number; x: number; y: number; size: Size; position: Point } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const panel = useRef<HTMLElement>(null); const input = useRef<HTMLInputElement>(null);
  const dock = useRef<HTMLSpanElement>(null); const animation = useRef<Animation | null>(null);
  const expansionOrigin = useRef<DOMRect | null>(null);
  const drag = useRef<{ pointer: number; x: number; y: number; start: Point } | null>(null);
  const pinch = useRef<Pinch | null>(null);
  const canSortAttachments = !minimized && !busy && draft.attachments.length > 1;
  const attachmentSort = useAttachmentSort<HTMLDivElement>({
    enabled: canSortAttachments,
    items: draft.attachments.map((item) => ({ id: attachmentId(item), name: item.name })),
    canStart: () => !animation.current && !pinch.current,
    onMove: (source, target) => {
      const current = latest.current;
      const attachments = moveAttachment(current.attachments, attachmentId, source, target);
      if (attachments !== current.attachments) update({ ...current, attachments });
    },
  });
  const queue = useRef<Promise<void>>(Promise.resolve()); const active = useRef(true);
  const pending = useRef(0); const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const viewKey = `mist-memo-expanded:${userId ?? "local"}`;
  const frameKey = `mist-memo-frame:${userId ?? "local"}`;

  const expandMemo = useCallback((animate = true) => {
    expansionOrigin.current = animate ? panel.current!.getBoundingClientRect() : null;
    const previous = expandedFrame.current ?? readStoredFrame(frameKey);
    const maxWidth = Math.min(640, window.innerWidth - 16);
    const maxHeight = Math.min(640, window.innerHeight - 16);
    const width = Math.max(Math.min(280, maxWidth), Math.min(previous?.size.width ?? (window.innerWidth <= 760 ? 320 : 344), maxWidth));
    const height = Math.max(Math.min(280, maxHeight), Math.min(previous?.size.height ?? 350, maxHeight));
    const origin = previous?.position ?? { x: (window.innerWidth - width) / 2, y: (window.innerHeight - height) / 2 };
    setSize({ width, height });
    setPosition(clampMemoPosition(origin, { width, height }));
    setMinimized(false);
    try { localStorage.setItem(viewKey, "true"); } catch { /* Window preferences are optional when browser storage is unavailable. */ }
  }, [viewKey, frameKey]);

  useEffect(() => {
    let frame: number | undefined;
    try { if (localStorage.getItem(viewKey) === "true") frame = requestAnimationFrame(() => expandMemo(false)); }
    catch { /* Keep the default collapsed state when browser storage is unavailable. */ }
    return () => { if (frame !== undefined) cancelAnimationFrame(frame); };
  }, [viewKey, expandMemo]);

  useEffect(() => {
    if (minimized || !position || !size) return;
    const persist = () => writeStoredFrame(frameKey, { position, size });
    const timer = setTimeout(persist, 150);
    window.addEventListener("pagehide", persist);
    return () => { clearTimeout(timer); window.removeEventListener("pagehide", persist); };
  }, [minimized, position, size, frameKey]);

  const animatePanel = useCallback((frames: Keyframe[], onFinish?: () => void, duration = 440) => {
    const element = panel.current!;
    const transition = element.animate(frames, { duration, easing: onFinish ? "cubic-bezier(.3,0,.65,1)" : "cubic-bezier(.22,.75,.25,1)", fill: "both" });
    animation.current = transition; element.dataset.animating = "true";
    void transition.finished.then(() => {
      if (animation.current !== transition) return;
      if (onFinish) onFinish();
      else { transition.cancel(); animation.current = null; delete element.dataset.animating; }
    }, () => {});
  }, []);

  useLayoutEffect(() => {
    const element = panel.current!;
    const from = expansionOrigin.current; expansionOrigin.current = null;
    if (!minimized && from && motionEnabled()) {
      const to = element.getBoundingClientRect();
      animatePanel([
        { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`, opacity: .75 },
        { transform: "translate(0, -2px) scale(1.015, 1.02)", opacity: 1, offset: .8 },
        { transform: "translate(0, 0) scale(1, 1)", opacity: 1 },
      ]);
    }
    return () => { animation.current?.cancel(); animation.current = null; delete element.dataset.animating; };
  }, [minimized, animatePanel]);

  useEffect(() => { active.current = true; return () => { active.current = false; clearTimeout(saveTimer.current); }; }, []);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => { if (event.key === "Tab") setKeyboardFocus(true); };
    const pointer = () => setKeyboardFocus(false);
    window.addEventListener("keydown", keyboard, true);
    window.addEventListener("pointerdown", pointer, true);
    return () => { window.removeEventListener("keydown", keyboard, true); window.removeEventListener("pointerdown", pointer, true); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const cloud = userId ? await cloudRequest() : null;
        const initial: Draft = cloud?.synced ? { text: cloud.text, attachments: cloud.attachments } : { text: readMemoCookie(), attachments: await readLocalAttachments() };
        if (cancelled) return;
        revision.current = cloud?.revision ?? 0; cloudIds.current = new Map(cloud?.attachments.map((item) => [item.id, item.id]));
        syncRef.current = !!cloud?.synced; setSynced(syncRef.current);
        latest.current = initial; saved.current = initial; setSavedDraft(initial); setDraft(initial); setReady(true); setError("");
        if (!cloud?.synced) storedLocal.current = initial.attachments;
      } catch (err) { if (!cancelled) setError(message(err)); }
    }
    void load(); return () => { cancelled = true; };
  }, [userId, reloadKey]);

  const persist = useCallback(async (snapshot: Draft, cloud: boolean) => {
    if (cloud) {
      const form = new FormData();
      form.set("memo", JSON.stringify({ text: snapshot.text, revision: revision.current, ids: snapshot.attachments.map((item) => cloudIds.current.get(item.id) ?? item.id) }));
      for (const item of snapshot.attachments) if (!cloudIds.current.has(item.id)) {
        if (!item.file) throw new Error("附件未能读取，请重新添加");
        form.append(String(item.id), item.file, item.name);
      }
      const result = await cloudRequest({ method: "PUT", body: form });
      revision.current = result.revision;
      const retained = new Set(result.attachments.map((item) => item.id));
      for (const [id, cloudId] of cloudIds.current) if (!retained.has(cloudId)) cloudIds.current.delete(id);
      for (const item of result.attachments) cloudIds.current.set(item.id, item.id);
      for (const [id, cloudId] of Object.entries(result.uploadedIds ?? {})) cloudIds.current.set(id, cloudId);
    } else {
      const attachments = snapshot.attachments.map((item) => {
        if (!item.file) throw new Error("附件未能保存在本地，请重试");
        return { ...item, file: item.file } satisfies LocalAttachment;
      });
      if (storedLocal.current !== snapshot.attachments) { await writeLocalAttachments(attachments); storedLocal.current = snapshot.attachments; }
      writeMemoCookie(snapshot.text);
    }
    saved.current = snapshot;
    if (active.current) setSavedDraft(snapshot);
  }, []);

  const enqueueSave = useCallback((snapshot: Draft, cloud: boolean) => {
    pending.current++; setSaving(true); setError("");
    const work = queue.current.catch(() => {}).then(async () => {
      if (active.current) await persist(snapshot, cloud);
    });
    queue.current = work;
    void work.catch((err) => { if (active.current) setError(message(err)); }).finally(() => {
      pending.current--; if (active.current && !pending.current) setSaving(false);
    });
    return work;
  }, [persist]);

  useEffect(() => {
    if (!ready || busy || saved.current === draft) return;
    saveTimer.current = setTimeout(() => { void enqueueSave(draft, synced).catch(() => {}); }, 500);
    return () => clearTimeout(saveTimer.current);
  }, [draft, ready, synced, busy, enqueueSave]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (latest.current !== saved.current || pending.current) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);

  function update(next: Draft) {
    latest.current = next; setDraft(next); setError("");
    // Save local text synchronously so closing immediately after typing does not lose it.
    if (!syncRef.current) { try { writeMemoCookie(next.text); } catch (err) { setError(message(err)); } }
  }

  function addFiles(files: File[] | FileList | null, fromDrop = false) {
    if (!files?.length || !ready || busy) return;
    const selected = Array.from(files);
    if (fromDrop) {
      const unsupported = selected.find((file) => !dropTypeAllowed(file));
      if (unsupported) { setError(`暂不支持拖入“${unsupported.name}”，请拖入${DROP_HINT}`); return; }
    }
    const incoming = selected.map((file) => ({ id: memoAttachmentId(), name: file.name || clipboardImageName(file.type), type: memoMimeType(file.type, file.name), size: file.size, file }));
    const attachments = [...latest.current.attachments, ...incoming]; const invalid = memoFileError(attachments);
    if (invalid) { setError(invalid); return; }
    update({ ...latest.current, attachments });
  }

  function pasteFiles(event: ReactClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files);
    if (!files.length) {
      const image = Array.from(event.clipboardData.items).find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
      if (image) files.push(image);
    }
    if (!files.length) return;
    event.preventDefault();
    addFiles(files);
  }

  function dragEnter(event: ReactDragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragOver(true);
  }
  function dragLeave(event: ReactDragEvent<HTMLElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragOver(false);
  }
  function allowDrop(event: ReactDragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }
  function dropFiles(event: ReactDragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragOver(false);
    addFiles(event.dataTransfer.files, true);
  }

  async function saveAsNote() {
    if (!onNoteSaved || !ready || busy || copying) return;
    const snapshot = latest.current;
    if (!noteBodyPresent(snapshot.text) && !snapshot.attachments.length) return;
    const invalid = noteFileError(snapshot.attachments);
    if (invalid) { toast.error(`无法存为笔记：${invalid}`); return; }
    setCopying(true);
    try {
      const files = snapshot.attachments.map((item): NoteDraftAttachment => {
        if (item.file) return { kind: "file", file: item.file, name: item.name, size: item.size };
        if (typeof item.id === "number" && syncRef.current) return { kind: "memo", id: item.id, name: item.name, size: item.size };
        throw new Error(`无法读取“${item.name}”，请重新添加`);
      });
      await writeNote(snapshot.text, files);
      if (active.current) { onNoteSaved(); toast.success("已存为笔记，原备忘录已保留"); }
    } catch (error) { if (active.current) toast.error(`无法存为笔记：${message(error)}`); }
    finally { if (active.current) setCopying(false); }
  }

  async function toggleSync() {
    if (!userId) { onLogin(); return; }
    clearTimeout(saveTimer.current); setTransferring(true); setError("");
    try {
      await queue.current.catch(() => {});
      const snapshot = latest.current;
      if (!syncRef.current) {
        await persist(snapshot, true);
        syncRef.current = true; setSynced(true);
        writeMemoCookie(""); await writeLocalAttachments([]); storedLocal.current = null;
      } else {
        const attachments: LocalAttachment[] = [];
        for (const item of snapshot.attachments) {
          let file = item.file;
          if (!file) {
            const response = await fetch(attachmentUrl(item.id), { cache: "no-store" });
            if (!response.ok) throw new Error(`无法下载“${item.name}”，请重试`);
            file = await response.blob();
          }
          attachments.push({ ...item, id: memoAttachmentId(), file });
        }
        const local = { text: snapshot.text, attachments };
        await writeLocalAttachments(attachments); writeMemoCookie(local.text);
        const result = await cloudRequest({ method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: revision.current }) });
        revision.current = result.revision; cloudIds.current.clear();
        syncRef.current = false; setSynced(false); latest.current = local; saved.current = local; setSavedDraft(local); storedLocal.current = local.attachments; setDraft(local);
      }
    } catch (err) { if (active.current) setError(message(err)); }
    finally { if (active.current) setTransferring(false); }
  }

  useImperativeHandle(ref, () => ({
    async save() {
      if (transferring) throw new Error("备忘录正在转移，请稍后再锁定");
      clearTimeout(saveTimer.current); setPreparingLock(true);
      try {
        await queue.current.catch(() => {});
        if (latest.current !== saved.current) await persist(latest.current, syncRef.current);
      } catch (err) {
        if (active.current) { setError(message(err)); if (minimized) expandMemo(); }
        throw err;
      } finally { if (active.current) setPreparingLock(false); }
    },
  }), [persist, transferring, minimized, expandMemo]);

  const clamp = useCallback((point: Point): Point => {
    const element = panel.current;
    return element ? clampMemoPosition(point, { width: element.offsetWidth, height: element.offsetHeight }) : point;
  }, []);
  useEffect(() => {
    if (minimized) return;
    const resize = () => setPosition((current) => current ? clamp(current) : null);
    const viewportResize = () => {
      animation.current?.finish();
      resize();
    };
    window.addEventListener("resize", viewportResize);
    const observer = new ResizeObserver(resize);
    if (panel.current) observer.observe(panel.current);
    return () => { window.removeEventListener("resize", viewportResize); observer.disconnect(); };
  }, [clamp, minimized]);

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (animation.current || event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    const rect = panel.current!.getBoundingClientRect();
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, start: { x: rect.left, y: rect.top } };
    event.currentTarget.setPointerCapture(event.pointerId); setDragging(true);
  }
  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const current = drag.current; if (!current || current.pointer !== event.pointerId) return;
    setPosition(clamp({ x: current.start.x + event.clientX - current.x, y: current.start.y + event.clientY - current.y }));
  }
  function stopDrag() { drag.current = null; setDragging(false); }
  function resizeMemo(next: Size, point: Point) {
    const width = Math.max(Math.min(280, window.innerWidth - 16), Math.min(next.width, 640, window.innerWidth - 16));
    const height = Math.max(Math.min(280, window.innerHeight - 16), Math.min(next.height, 640, window.innerHeight - 16));
    setSize({ width, height });
    setPosition(clampMemoPosition(point, { width, height }));
  }
  function startResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (animation.current || event.button !== 0) return;
    event.preventDefault();
    const rect = panel.current!.getBoundingClientRect();
    resizeDrag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, size: { width: rect.width, height: rect.height }, position: { x: rect.left, y: rect.top } };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveResize(event: ReactPointerEvent<HTMLButtonElement>) {
    const current = resizeDrag.current; if (!current || current.pointer !== event.pointerId) return;
    resizeMemo({ width: current.size.width + event.clientX - current.x, height: current.size.height + event.clientY - current.y }, current.position);
  }
  function startPinch(event: ReactTouchEvent<HTMLElement>) {
    if (minimized || animation.current || event.touches.length < 2) return;
    // Events from the attachment dialog portal also bubble through React to the memo.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    if (pinch.current) return;
    attachmentSort.cancel();
    const rect = panel.current!.getBoundingClientRect();
    const first = event.touches[0]; const second = event.touches[1];
    const center = { x: (first.clientX + second.clientX) / 2, y: (first.clientY + second.clientY) / 2 };
    pinch.current = {
      distance: Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY),
      size: { width: rect.width, height: rect.height },
      anchor: { x: center.x - rect.left, y: center.y - rect.top },
    };
    drag.current = null; resizeDrag.current = null; setDragging(false);
  }
  function movePinch(event: ReactTouchEvent<HTMLElement>) {
    const current = pinch.current; if (!current || event.touches.length < 2) return;
    event.preventDefault();
    const first = event.touches[0]; const second = event.touches[1];
    const distance = Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
    const center = { x: (first.clientX + second.clientX) / 2, y: (first.clientY + second.clientY) / 2 };
    const scale = Math.max(.5, Math.min(2, distance / current.distance));
    resizeMemo(
      { width: current.size.width * scale, height: current.size.height * scale },
      { x: center.x - current.anchor.x * scale, y: center.y - current.anchor.y * scale },
    );
  }
  function stopPinch(event: ReactTouchEvent<HTMLElement>) {
    if (event.touches.length < 2) pinch.current = null;
  }
  function minimize() {
    if (animation.current) return;
    if (minimized) {
      expandMemo();
      return;
    }
    attachmentSort.cancel();
    const from = panel.current!.getBoundingClientRect();
    expandedFrame.current = { position: { x: from.left, y: from.top }, size: { width: from.width, height: from.height } };
    try { localStorage.setItem(viewKey, "false"); } catch { /* The memo can still minimize without storing its window preference. */ }
    const collapse = () => { setPosition(null); setMinimized(true); };
    if (!motionEnabled()) { collapse(); return; }
    const to = dock.current!.getBoundingClientRect();
    const x = to.left - from.left; const y = to.top - from.top;
    const width = to.width / from.width; const height = to.height / from.height;
    animatePanel([
      { transform: "translate(0, 0) scale(1, 1)", clipPath: "polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)", opacity: 1, offset: 0 },
      { transform: `translate(${x * .06}px, ${y * .08}px) scale(${1 - (1 - width) * .35}, ${1 - (1 - height) * .08})`, clipPath: "polygon(0% 0%, 100% 0%, 84% 100%, 16% 100%)", opacity: 1, offset: .24 },
      { transform: `translate(${x * .45}px, ${y * .42}px) scale(${1 - (1 - width) * .84}, ${1 - (1 - height) * .42})`, clipPath: "polygon(8% 0%, 92% 0%, 70% 100%, 30% 100%)", opacity: .95, offset: .52 },
      { transform: `translate(${x * .9}px, ${y * .84}px) scale(${1 - (1 - width) * .98}, ${1 - (1 - height) * .84})`, clipPath: "polygon(12% 0%, 88% 0%, 78% 100%, 22% 100%)", opacity: .8, offset: .8 },
      { transform: `translate(${x}px, ${y}px) scale(${width}, ${height})`, clipPath: "polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)", opacity: .35, offset: 1 },
    ], collapse, 620);
  }
  const total = draft.attachments.reduce((sum, item) => sum + item.size, 0);
  const dirty = savedDraft !== draft;
  const launcherLabel = <><StickyNote size={16} aria-hidden="true" /><strong>备忘录</strong></>;

  const content = <section ref={panel} aria-label="备忘录，移动端可用双指放大或缩小" data-keyboard-focus={keyboardFocus} onTouchStart={startPinch} onTouchMove={movePinch} onTouchEnd={stopPinch} onTouchCancel={stopPinch} onDragEnter={minimized ? undefined : dragEnter} onDragOver={minimized ? undefined : allowDrop} onDragLeave={minimized ? undefined : dragLeave} onDrop={minimized ? undefined : dropFiles} className={`memo-panel${minimized ? " memo-minimized" : ""}${dragging ? " memo-dragging" : ""}${dragOver && !minimized ? " memo-drag-over" : ""}${size && !minimized ? " memo-sized" : ""}`} style={{ ...(position ? { left: position.x, top: position.y, bottom: "auto" } : {}), ...(!minimized && size ? size : {}) }}>
    {minimized ? <button type="button" className="memo-launcher" aria-label="展开备忘录" aria-expanded={false} onClick={minimize}>{launcherLabel}</button> : <div className="memo-header" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}>
      <Tooltip content="拖动调整位置，或使用方向键"><div className="memo-drag-handle" tabIndex={0} role="button" aria-label="移动备忘录，使用方向键调整位置" onKeyDown={(event) => {
        if (animation.current) return;
        const steps: Record<string, Point> = { ArrowLeft: { x: -16, y: 0 }, ArrowRight: { x: 16, y: 0 }, ArrowUp: { x: 0, y: -16 }, ArrowDown: { x: 0, y: 16 } };
        const step = steps[event.key]; if (!step) return; event.preventDefault();
        const rect = panel.current!.getBoundingClientRect();
        setPosition(clamp({ x: rect.left + step.x, y: rect.top + step.y }));
      }}><StickyNote size={16} /><strong>备忘录</strong></div></Tooltip>
      {onNoteSaved && <Tooltip content="存为笔记"><button type="button" aria-label="存为笔记" aria-busy={copying} disabled={busy || copying || !ready || (!noteBodyPresent(draft.text) && !draft.attachments.length)} onClick={() => void saveAsNote()}>{copying ? <Loader2 size={16} className="spin" /> : <Save size={16} />}</button></Tooltip>}
      <button type="button" role="switch" aria-label="云端同步" aria-checked={synced} aria-busy={transferring} title={synced ? "切换到本机保存" : "切换到云端同步"} className="memo-sync-switch" disabled={!ready || busy} onClick={() => void toggleSync()}><span className="memo-sync-text">{synced ? "云端" : "本机"}</span><span className="memo-sync-thumb">{transferring && <Loader2 size={10} className="spin" />}</span></button>
      <Tooltip content="收起并回到左下角"><button type="button" aria-label="收起并回到左下角" aria-expanded={true} onClick={minimize}><Minus size={17} /></button></Tooltip>
    </div>}
    {!minimized && <div className="memo-body">
      {dragOver && <div className="memo-drop-hint" role="status">松开鼠标上传附件</div>}
      <textarea aria-label="备忘录内容" placeholder="随手记下灵感、待办或临时资料…" maxLength={MEMO_TEXT_LIMIT} value={draft.text} disabled={!ready || busy} onPaste={pasteFiles} onChange={(event) => update({ ...latest.current, text: event.target.value })} />
      <div className="memo-editor-meta"><span role="status">{preparingLock || locking ? "正在保存并锁定…" : !ready ? "正在读取…" : transferring ? "正在转移备忘录…" : saving ? "正在保存…" : error ? "保存未完成" : dirty ? "等待保存…" : synced ? "已保存到云端" : "已保存在本机"}</span><span>{draft.text.length}/{MEMO_TEXT_LIMIT}</span></div>
      {draft.attachments.length > 0 && <div className="memo-attachments" {...attachmentSort.listProps}>
        {draft.attachments.map((item) => {
          const id = String(item.id);
          return <AttachmentItem key={item.id} item={item} sortable={canSortAttachments} sorting={attachmentSort.sorting(id)}
            onRemove={() => { if (!busy && !attachmentSort.isTracking()) update({ ...latest.current, attachments: latest.current.attachments.filter((file) => file.id !== item.id) }); }} />;
        })}
        <span className="sr-only" role="status">{attachmentSort.announcement}</span>
      </div>}
      <input ref={input} type="file" multiple className="sr-only" tabIndex={-1} aria-label="上传备忘录附件" onChange={(event) => { addFiles(event.target.files); event.target.value = ""; }} />
      {error && <div className="memo-error" role="alert"><span>{error}</span><button type="button" disabled={busy || saving} onClick={() => { if (ready) void enqueueSave(latest.current, syncRef.current).catch(() => {}); else setReloadKey((value) => value + 1); }}>重试</button></div>}
    </div>}
    {!minimized && <div className="memo-tools">
      <Tooltip content={`最多10个，单个限${Math.round(MEMO_FILE_LIMIT / 1024 / 1024)}MB，总计限100MB`}><button type="button" className="memo-add-file" disabled={!ready || busy} onClick={() => input.current?.click()}><Paperclip size={14} />添加附件</button></Tooltip>
      <div className="memo-capacity"><span>{draft.attachments.length}/{MEMO_ATTACHMENT_LIMIT} · {memoSize(total)} / 100MB</span><Tooltip content="按住拖动调整大小；移动端可双指缩放"><button type="button" className="memo-resize-handle" aria-label="调整备忘录大小，移动端可双指缩放" onPointerDown={startResize} onPointerMove={moveResize} onPointerUp={() => { resizeDrag.current = null; }} onPointerCancel={() => { resizeDrag.current = null; }} onLostPointerCapture={() => { resizeDrag.current = null; }} onKeyDown={(event) => {
        if (animation.current) return;
        const steps: Record<string, Point> = { ArrowLeft: { x: -24, y: 0 }, ArrowRight: { x: 24, y: 0 }, ArrowUp: { x: 0, y: -24 }, ArrowDown: { x: 0, y: 24 } };
        const step = steps[event.key]; if (!step) return; event.preventDefault();
        const rect = panel.current!.getBoundingClientRect();
        resizeMemo({ width: rect.width + step.x, height: rect.height + step.y }, { x: rect.left, y: rect.top });
      }}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 13 13 5M9 13l4-4M12.5 13h.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg></button></Tooltip></div></div>}
  </section>;
  return <><span ref={dock} className="memo-dock-target" aria-hidden="true"><span className="memo-launcher">{launcherLabel}</span></span>{minimized ? content : createPortal(content, document.body)}</>;
}


