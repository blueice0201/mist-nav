"use client";

import { useEffect, useRef, useState } from "react";
import { LockKeyhole, LockKeyholeOpen, Pin } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { noteBodyPresent, notePreviewTimeLabel, noteTitle, type Note } from "@/lib/notes";

export type NoteCardItem = Pick<Note, "id" | "title" | "body" | "updatedAt" | "locked" | "accessHint" | "pinned" | "passwordMode">;

const excerptLength = 80;
function excerpt(body: string) {
  const text = body
    .replace(/`{1,3}/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > excerptLength ? `${text.slice(0, excerptLength)}…` : text;
}

export function NoteCardDock({ notes, onOpenNote, onTogglePin, onToggleLock, onReorder, busy, className }: {
  notes: NoteCardItem[];
  onOpenNote: (id: number) => void;
  onTogglePin: (note: NoteCardItem) => void;
  onToggleLock: (note: NoteCardItem, trigger: HTMLButtonElement) => void;
  onReorder: (ids: number[]) => void;
  busy?: boolean;
  className?: string;
}) {
  const [order, setOrder] = useState<number[]>(() => notes.map((note) => note.id));
  const dragId = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [overId, setOverId] = useState<number | null>(null);

  useEffect(() => {
    // Follow the list order from the active sort. Keeping the previous drag
    // order and appending new ids would place a new note at the end.
    setOrder(notes.map((note) => note.id));
  }, [notes]);

  const byId = new Map(notes.map((note) => [note.id, note] as const));
  const ordered = order.map((id) => byId.get(id)).filter((note): note is NoteCardItem => !!note);
  for (const note of notes) if (!order.includes(note.id)) ordered.push(note);

  // Pinned and unpinned notes are separate groups: only cards within the same group can swap.
  function sameGroup(fromId: number | null, targetId: number) {
    if (fromId === null) return false;
    const from = byId.get(fromId);
    const target = byId.get(targetId);
    return !!from && !!target && from.pinned === target.pinned;
  }

  function drop(targetId: number) {
    const from = dragId.current;
    dragId.current = null;
    setOverId(null);
    setDragging(false);
    if (from === null || from === targetId || !sameGroup(from, targetId)) return;
    const fromIndex = order.indexOf(from);
    const toIndex = order.indexOf(targetId);
    if (fromIndex < 0 || toIndex < 0) return;
    const next = [...order];
    next.splice(fromIndex, 1);
    next.splice(toIndex, 0, from);
    setOrder(next);
    onReorder(next);
  }

  return <div className={className ? `note-card-dock ${className}` : "note-card-dock"} role="list" aria-label="笔记卡片">
    {ordered.map((note) => {
      const time = new Date(note.updatedAt);
      const title = note.title || noteTitle(note.body);
      const summary = note.locked ? (note.accessHint ?? "笔记已锁定") : noteBodyPresent(note.body) ? excerpt(note.body) || "无文字" : "无文字";
      return <article key={note.id} role="listitem" className="note-card-item"
        data-dragging={dragging && dragId.current === note.id ? "true" : undefined}
        data-over={overId === note.id && dragId.current !== note.id ? "true" : undefined}
        draggable
        onDragStart={(event) => {
          dragId.current = note.id;
          setDragging(true);
          event.dataTransfer.effectAllowed = "move";
          try { event.dataTransfer.setData("text/plain", String(note.id)); } catch { /* ignore */ }
        }}
        onDragEnter={() => { if (dragId.current !== null && dragId.current !== note.id && sameGroup(dragId.current, note.id)) setOverId(note.id); else setOverId(null); }}
        onDragOver={(event) => { if (sameGroup(dragId.current, note.id)) event.preventDefault(); }}
        onDrop={(event) => { event.preventDefault(); drop(note.id); }}
        onDragEnd={() => { dragId.current = null; setOverId(null); setDragging(false); }}>
        <button type="button" className="note-card-main" onClick={() => onOpenNote(note.id)} aria-label={`打开笔记：${title}`}>
          <span className="note-card-item-head">
            <span className="note-card-item-title" title={title}>{title}</span>
          </span>
          <span className="note-card-item-excerpt" data-locked={note.locked || undefined}>{summary}</span>
          <span className="note-card-item-foot">
            <time className="note-card-item-time" dateTime={time.toISOString()}>{notePreviewTimeLabel(time)}</time>
          </span>
        </button>
        <div className="note-card-badges">
          {note.pinned && <Tooltip content="已置顶"><button type="button" className="note-card-pin" aria-label="取消置顶" disabled={busy}
            onClick={() => onTogglePin(note)}>
            <Pin size={12} strokeWidth={2} aria-hidden="true" />
          </button></Tooltip>}
          {note.passwordMode && <Tooltip content={note.locked ? "已加锁" : "已解锁"}><button type="button" className="note-card-lock" aria-label={note.locked ? "解锁笔记" : "锁定笔记"} disabled={busy}
            onClick={(event) => onToggleLock(note, event.currentTarget)}>
            {note.locked ? <LockKeyhole size={13} aria-hidden="true" /> : <LockKeyholeOpen size={13} aria-hidden="true" />}
          </button></Tooltip>}
        </div>
      </article>;
    })}
  </div>;
}
