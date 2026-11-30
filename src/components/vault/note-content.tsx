import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function NoteMarkdown({ body, textOnly = false }: { body: string; textOnly?: boolean }) {
  return <div className="note-markdown"><ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={{
    a: ({ href, children }) => !textOnly && href && /^(https?:\/\/|mailto:)/i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
    img: ({ alt }) => textOnly ? alt || null : <span className="note-image-alt">[图片{alt ? `：${alt}` : ""}]</span>,
  }}>{body}</ReactMarkdown></div>;
}
