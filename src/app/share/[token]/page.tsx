import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { resolveShareView, shareCookieName } from "@/server/note-links";
import { NoteMarkdown } from "@/components/vault/note-content";
import { NoteAttachmentList } from "@/components/vault/note-attachments";
import { noteAttachmentMedia, noteBodyPresent } from "@/lib/notes";
import { ShareUnlock } from "./share-unlock";
import { ShareAutoVerify } from "./share-auto-verify";

export const dynamic = "force-dynamic";
export const metadata = { title: "分享的笔记", robots: { index: false, follow: false } };

function Shell({ children, center = false, stage = false }: { children: React.ReactNode; center?: boolean; stage?: boolean }) {
  return (
    <main className={stage ? "share-page share-page-stage" : "share-page"}>
      <header className="share-page-header">
        <Link href="/" className="share-home"><ArrowLeft size={16} aria-hidden="true" />返回首页</Link>
      </header>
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

export default async function SharePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ p?: string }> }) {
  const { token } = await params;
  const { p } = await searchParams;
  if (!/^\d{6}$/.test(token)) notFound();
  const cookie = (await cookies()).get(shareCookieName(token))?.value ?? null;
  const view = await resolveShareView(token, cookie, p ?? undefined);

  if (view.state === "missing") notFound();

  if (view.state === "expired") {
    return <Shell><p className="share-empty" role="status">该分享链接已过期或无效。</p></Shell>;
  }

  if (view.state === "password") {
    return <Shell center><ShareUnlock token={token} /></Shell>;
  }

  const { note } = view;
  const stage = soloMediaStage(note);
  return <Shell stage={stage}>
    {p && <ShareAutoVerify token={token} password={p} />}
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
