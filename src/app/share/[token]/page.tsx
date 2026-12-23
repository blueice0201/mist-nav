import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { resolveShareView, shareCookieName } from "@/server/note-links";
import { NoteMarkdown } from "@/components/vault/note-content";
import { NoteAttachmentList } from "@/components/vault/note-attachments";
import { noteAttachmentMedia, noteBodyPresent } from "@/lib/notes";
import { ShareUnlock } from "./share-unlock";
import { ShareAutoVerify } from "./share-auto-verify";
import { ShareRecordVisit } from "./share-record-visit";

export const dynamic = "force-dynamic";

type SharePageProps = { params: Promise<{ token: string }>; searchParams: Promise<{ p?: string }> };

const getShareView = cache(async (token: string, password?: string) => {
  if (!/^\d{6}$/.test(token)) notFound();
  const cookie = (await cookies()).get(shareCookieName(token))?.value ?? null;
  return resolveShareView(token, cookie, password);
});

export async function generateMetadata({ params, searchParams }: SharePageProps): Promise<Metadata> {
  const { token } = await params;
  const { p } = await searchParams;
  const view = await getShareView(token, p);
  return { title: view.state === "ok" ? view.note.title : "分享的笔记", robots: { index: false, follow: false } };
}

function Shell({ children, title, center = false, stage = false }: { children: React.ReactNode; title?: string; center?: boolean; stage?: boolean }) {
  return (
    <main className={stage ? "share-page share-page-stage" : "share-page"}>
      {title && <header className="share-page-header"><h1>{title}</h1></header>}
      <div className={center ? "share-page-body share-page-body-center" : stage ? "share-page-body share-page-body-stage" : "share-page-body"}>{children}</div>
    </main>
  );
}

function soloMediaStage(note: { body: string; attachments: { name: string; type: string }[] }) {
  if (noteBodyPresent(note.body) || note.attachments.length !== 1) return false;
  const file = note.attachments[0];
  const { kind } = noteAttachmentMedia(file.name, file.type);
  return kind === "image" || kind === "video";
}

export default async function SharePage({ params, searchParams }: SharePageProps) {
  const { token } = await params;
  const { p } = await searchParams;
  const view = await getShareView(token, p);

  if (view.state === "missing") notFound();

  if (view.state === "expired") {
    return <Shell><p className="share-empty" role="status">该分享链接已过期或无效。</p></Shell>;
  }

  if (view.state === "password") {
    return <Shell center><ShareUnlock token={token} /></Shell>;
  }

  const { note } = view;
  const stage = soloMediaStage(note);
  return <Shell title={note.title} stage={stage}>
    {p && view.hasPassword
      ? <ShareAutoVerify token={token} password={p} />
      : <ShareRecordVisit key={view.linkId} token={token} linkId={view.linkId} />}
    <article className="share-note">
      {noteBodyPresent(note.body) && <NoteMarkdown body={note.body} />}
      {note.attachments.length > 0 && <NoteAttachmentList
        files={note.attachments}
        hrefs={Object.fromEntries(note.attachments.map((a) => [a.id, `/api/share/${token}/attachments/${a.id}`]))}
        standaloneMedia={!noteBodyPresent(note.body)}
        fillViewport={stage}
      />}
    </article>
  </Shell>;
}
