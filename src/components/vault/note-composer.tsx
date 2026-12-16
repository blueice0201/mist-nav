import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent } from "react";
import { CircleHelp, FileUp, Loader2, LockKeyhole, Paperclip, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { memoAttachmentId, memoSize } from "@/lib/memo";
import { generateNoteTitle, noteAttachmentUrl, noteBodyPresent, noteFileError, type NoteAccessChanges, type NoteDraftAttachment, type NotePasswordMode, type NoteSaveResult } from "@/lib/notes";
import { writeNote } from "@/lib/notes-client";
import { MAX_ATTACHMENT_FILE_SIZE, PRIVATE_ATTACHMENT_COUNT, PRIVATE_ATTACHMENT_TOTAL_SIZE } from "@/lib/private-attachments";
import { NoteAttachmentChip } from "./note-attachments";
import { NotePasswordDialog } from "./note-password-dialog";
import { NoteMarkdown } from "./note-content";
import { NoteMarkdownGuide } from "./note-markdown-guide";
import { moveAttachment, useAttachmentSort } from "./use-attachment-sort";

type DraftAttachment = (Extract<NoteDraftAttachment, { kind: "file" }> & { draftId: string }) | Exclude<NoteDraftAttachment, { kind: "file" }>;
const attachmentId = (item: DraftAttachment) => item.kind === "file" ? item.draftId : `${item.kind}-${item.id}`;
const attachmentScrollArea = (list: HTMLUListElement) => list.closest<HTMLElement>(".notes-compose-body, .workspace-content") ?? list;

export type NoteDraft = { body: string; title: string; attachments: DraftAttachment[]; preview: boolean } & NoteAccessChanges;
export const emptyNoteDraft: NoteDraft = { body: "", title: "", attachments: [], preview: false };

const DROP_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "heic", "heif", "svg", "pdf", "txt", "md", "markdown", "csv", "json", "xml", "rtf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "zip", "rar", "7z", "tar", "gz", "mp3", "wav", "m4a", "aac", "ogg", "flac", "mp4", "m4v", "mov", "webm", "ogv"]);
const DROP_TYPES = ["image/", "audio/", "video/", "text/", "application/pdf", "application/json", "application/xml", "application/rtf", "application/zip", "application/x-zip-compressed", "application/x-rar-compressed", "application/x-7z-compressed", "application/gzip", "application/x-tar", "application/msword", "application/vnd.openxmlformats-officedocument.", "application/vnd.ms-"];
const dropAllowed = (file: File) => {
  const extension = /\.([^.\\/]+)$/.exec(file.name)?.[1].toLowerCase();
  return (extension && DROP_EXTENSIONS.has(extension)) || DROP_TYPES.some((prefix) => file.type.toLowerCase().startsWith(prefix));
};

export function NoteComposer({ draft, onDraftChange, edit, busy, saving, onSavingChange, onSaved, onCancel }: {
  draft: NoteDraft; onDraftChange: (update: (current: NoteDraft) => NoteDraft) => void;
  edit?: { id: number; revision: number; passwordMode: NotePasswordMode | null }; busy: boolean; saving: boolean;
  onSavingChange: (saving: boolean) => void; onSaved: (result: NoteSaveResult) => void; onCancel?: () => void;
}) {
  const { body, title, attachments, preview, accessPassword, accessHint } = draft;
  const passwordMode = accessPassword === undefined ? edit?.passwordMode ?? null
    : accessPassword === null ? null : accessPassword === "" ? "login" : "custom";
  function handleTitleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") event.preventDefault();
  }
  const [passwordTrigger, setPasswordTrigger] = useState<HTMLButtonElement | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null); const importInput = useRef<HTMLInputElement>(null);
  const importGeneration = useRef(0);
  const composing = useRef(false);
  const composingClear = useRef(0);
  const inline = !!edit;
  const canSortAttachments = !busy && attachments.length > 1;
  const attachmentSort = useAttachmentSort<HTMLUListElement>({
    enabled: canSortAttachments,
    items: attachments.map((item) => ({ id: attachmentId(item), name: item.name })),
    scrollArea: attachmentScrollArea,
    onMove: (source, target) => onDraftChange((current) => {
      const reordered = moveAttachment(current.attachments, attachmentId, source, target);
      return reordered === current.attachments ? current : { ...current, attachments: reordered };
    }),
  });
  useEffect(() => () => { importGeneration.current++; window.clearTimeout(composingClear.current); }, []);
  useLayoutEffect(() => {
    const field = textarea.current;
    if (!inline || !field) return;
    const form = field.form;
    const viewport = form?.closest(".workspace-content");
    const target = form && viewport && form.offsetHeight <= viewport.clientHeight ? form : field;
    field.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest" });
  }, [inline]);
  useLayoutEffect(() => {
    const field = textarea.current;
    if (!field || CSS.supports("field-sizing", "content")) return;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = field.scrollTop;
        field.style.height = "0px";
        field.style.height = `${field.scrollHeight}px`;
        field.scrollTop = top;
      });
    };
    fit();
    let lastWidth = field.clientWidth;
    const observer = new ResizeObserver(() => { if (lastWidth !== field.clientWidth) { lastWidth = field.clientWidth; fit(); } });
    if (field.parentElement) observer.observe(field.parentElement);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [body, preview]);

  async function save() {
    if (busy || (!noteBodyPresent(body) && !attachments.length)) return;
    const invalid = noteFileError(attachments);
    if (invalid) { setError(invalid); return; }
    onSavingChange(true); setError(""); importGeneration.current++;
    const finalTitle = edit ? title : generateNoteTitle(body);
    try { onSaved(await writeNote(body, attachments, edit, { accessPassword, accessHint }, finalTitle)); }
    catch (error) { setError(error instanceof Error ? error.message : "操作未完成，请重试"); }
    finally { onSavingChange(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void save();
  }
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.repeat) return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (composing.current) { event.preventDefault(); return; }
    event.preventDefault();
    void save();
  }
  function handleFiles(files: File[] | FileList | null, fromDrop = false) {
    if (busy || !files?.length) return;
    const list = Array.from(files);
    if (fromDrop) {
      const unsupported = list.find((file) => !dropAllowed(file));
      if (unsupported) { setError(`暂不支持拖入“${unsupported.name}”`); return; }
    }
    const added = list.map((file) => ({ kind: "file" as const, draftId: memoAttachmentId(), file, name: file.name, size: file.size }));
    const next = [...attachments, ...added];
    const invalid = noteFileError(next);
    if (invalid) { setError(invalid); return; }
    onDraftChange((current) => ({ ...current, attachments: next })); setError("");
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files);
    if (!files.length) {
      const image = Array.from(event.clipboardData.items).find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
      if (image) files.push(image);
    }
    if (!files.length) return;
    event.preventDefault();
    handleFiles(files);
  }

  function handleDragEnter(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragOver(true);
  }
  function handleDragOver(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragOver(true);
  }
  function handleDragLeave(event: DragEvent<HTMLFormElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragOver(false);
  }
  function handleDrop(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragOver(false);
    handleFiles(event.dataTransfer.files, true);
  }

  async function importMarkdown(file?: File) {
    if (!file) return;
    if (!/\.md$/i.test(file.name)) { setError("请选择 .md 文件"); return; }
    const generation = importGeneration.current;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (generation !== importGeneration.current) return;
      if (text.includes("\0")) throw new Error("invalid text");
      onDraftChange((current) => ({ ...current, body: current.body ? `${current.body}\n\n${text}` : text, preview: false })); setError("");
    } catch { if (generation === importGeneration.current) setError("无法导入，请选择 UTF-8 编码的 Markdown 文件"); }
  }

  const characterCount = [...body.replace(/\s/g, "")].length;
  const attachmentBytes = attachments.reduce((total, file) => total + file.size, 0);
  return <><form className={`notes-composer${dragOver ? " notes-drop-over" : ""}`} onSubmit={submit} aria-label={edit ? "编辑笔记" : "新建笔记"} onDragEnter={handleDragEnter} onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
    <div className="notes-entry">
      {edit && (
        <div className="notes-title-wrap">
          <input className="notes-title" aria-label="笔记标题" placeholder="标题..." value={title} disabled={busy} onChange={(event) => { onDraftChange((current) => ({ ...current, title: event.target.value })); }} onKeyDown={handleTitleKeyDown} />
        </div>
      )}
      {preview ? <>
        <Tooltip content="Markdown 语法示例" side="bottom"><button type="button" className="notes-preview-help" aria-label="查看 Markdown 语法示例" aria-haspopup="dialog" onClick={() => setGuideOpen(true)}><CircleHelp size={17} aria-hidden="true" /></button></Tooltip>
        <div className="notes-preview" aria-label="Markdown 预览" tabIndex={0}>{noteBodyPresent(body) ? <NoteMarkdown body={body} /> : <span className="notes-muted">这里会显示 Markdown 预览。</span>}</div>
      </>
        : <textarea ref={textarea} aria-label="笔记正文" placeholder="有什么想记下来的？按 Enter 保存，Shift+Enter 换行" enterKeyHint="send" value={body} rows={3} disabled={busy} onPaste={handlePaste} onCompositionStart={() => { window.clearTimeout(composingClear.current); composing.current = true; }} onCompositionEnd={() => { window.clearTimeout(composingClear.current); composingClear.current = window.setTimeout(() => { composing.current = false; }, 0); }} onKeyDown={handleKeyDown} onChange={(event) => { const body = event.target.value; onDraftChange((current) => ({ ...current, body })); }} />}
    </div>
    <div className="notes-tools">
      <Tooltip className="notes-attachment-tooltip" content={`添加附件：最多10个文件\n单个限${Math.round(MAX_ATTACHMENT_FILE_SIZE / 1024 / 1024)}MB，总计限100MB`}><button className="notes-icon" type="button" aria-label="添加附件" disabled={busy} onClick={() => upload.current?.click()}><Paperclip size={18} /></button></Tooltip>
      <Tooltip content="导入 Markdown"><button className="notes-icon" type="button" aria-label="导入 Markdown" disabled={busy} onClick={() => importInput.current?.click()}><FileUp size={18} /></button></Tooltip>
      <Tooltip content={passwordMode ? "已启用访问密码 · 点击更改" : "设置访问密码"}>
        <button className="notes-icon notes-password-toggle" type="button" aria-label="设置访问密码" aria-pressed={!!passwordMode} aria-haspopup="dialog" disabled={busy}
          onClick={(event) => setPasswordTrigger(event.currentTarget)}><LockKeyhole size={18} aria-hidden="true" /></button>
      </Tooltip>
      <input ref={upload} type="file" hidden multiple onChange={(event) => { handleFiles(event.target.files); event.target.value = ""; }} />
      <input ref={importInput} type="file" hidden accept=".md,text/markdown" onChange={(event) => { void importMarkdown(event.target.files?.[0]); event.target.value = ""; }} />
      <div className="notes-stats">
        {attachments.length > 0 && <span className="notes-attachment-count">{attachments.length}/{PRIVATE_ATTACHMENT_COUNT} · {memoSize(attachmentBytes)} / {PRIVATE_ATTACHMENT_TOTAL_SIZE / (1024 * 1024)}MB</span>}
        <span className="notes-character-count">{characterCount} 字</span>
      </div>
    </div>
    {attachments.length > 0 && <ul className="notes-files" {...attachmentSort.listProps}>{attachments.map((file) => {
      const id = attachmentId(file);
      return <NoteAttachmentChip key={id} name={file.name} size={file.size} type={file.kind === "file" ? file.file.type : file.type}
        file={file.kind === "file" ? file.file : undefined} href={file.kind === "note" && edit ? noteAttachmentUrl(edit.id, file.id) : undefined}
        sortId={id} sortable={canSortAttachments} sorting={attachmentSort.sorting(id)} removeDisabled={busy} onRemove={() => {
          if (attachmentSort.isTracking()) return;
          onDraftChange((current) => ({ ...current, attachments: current.attachments.filter((item) => attachmentId(item) !== id) }));
          setError("");
        }} />;
    })}</ul>}
    <span className="sr-only" role="status">{attachmentSort.announcement}</span>
    {error && <p className="notes-error" role="alert">{error}</p>}
    <div className="notes-composer-footer">
      <div className="notes-composer-display">
        <div className="notes-mode" role="group" data-mode={preview ? "preview" : "edit"} aria-label="正文显示方式">
          <button type="button" disabled={busy} aria-pressed={!preview} onClick={() => onDraftChange((current) => ({ ...current, preview: false }))}>编辑</button><button type="button" disabled={busy} aria-pressed={preview} onClick={() => onDraftChange((current) => ({ ...current, preview: true }))}>预览</button>
        </div>
        {edit && <span className="notes-edit-status">正在编辑笔记</span>}
      </div>
      <div className="notes-composer-actions">
        {edit && <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={onCancel}>取消编辑</Button>}
        <Button type="submit" size="sm" disabled={busy || (!noteBodyPresent(body) && !attachments.length)}>{saving ? <Loader2 size={16} className="spin" /> : <Send size={15} />} {saving ? "正在保存" : edit ? "保存修改" : "保存笔记"}</Button>
      </div>
    </div>
  </form>
    {passwordTrigger && <NotePasswordDialog mode="configure" currentMode={passwordMode} initialHint={edit?.passwordMode ? undefined : accessHint ?? ""}
      trigger={passwordTrigger} onClose={() => setPasswordTrigger(null)}
      onSubmit={(changes) => onDraftChange((current) => ({ ...current, accessHint: changes.accessHint ?? current.accessHint, accessPassword: changes.accessPassword ?? current.accessPassword }))}
      onRemove={passwordMode ? () => onDraftChange((current) => ({ ...current, accessPassword: null, accessHint: undefined })) : undefined} />}
    <NoteMarkdownGuide open={guideOpen} onClose={() => setGuideOpen(false)} />
  </>;
}



