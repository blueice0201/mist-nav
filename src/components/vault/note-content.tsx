import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { NoteCodeBlock } from "./note-code-block";

export function NoteMarkdown({ body, textOnly = false, truncated = false }: { body: string; textOnly?: boolean; truncated?: boolean }) {
  return <div className="note-markdown"><ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={{
    a: ({ href, children }) => !textOnly && href && /^(https?:\/\/|mailto:)/i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
    img: ({ alt }) => textOnly ? alt || null : <span className="note-image-alt">[图片{alt ? `：${alt}` : ""}]</span>,
    pre: ({ node, children }) => {
      const code = node?.children[0];
      if (code?.type !== "element" || code.tagName !== "code") return <pre>{children}</pre>;
      const classes = code.properties.className;
      const language = Array.isArray(classes) ? classes.find((value) => typeof value === "string" && value.startsWith("language-")) : undefined;
      const label = typeof language === "string" ? language.slice("language-".length) : "代码块";
      const end = node?.position?.end.offset;
      const cutOff = truncated && end !== undefined && !body.slice(end).trim();
      if (textOnly || cutOff) return <div className="note-code-label">{label}{cutOff && " · 请查看全文"}</div>;
      const text = code.children[0];
      // The Markdown renderer adds a trailing newline to nonempty code blocks.
      return <NoteCodeBlock label={label} code={text?.type === "text" ? text.value.replace(/\n$/, "") : ""} />;
    },
  }}>{body}</ReactMarkdown></div>;
}
