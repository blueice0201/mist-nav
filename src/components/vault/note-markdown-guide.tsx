"use client";

import { useRef, type UIEvent } from "react";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { NoteMarkdown } from "./note-content";

const markdownExample = [
  "# 一级标题",
  "## 二级标题",
  "### 三级标题",
  "#### 四级标题",
  "##### 五级标题",
  "###### 六级标题",
  "",
  "普通文本",
  "**粗体文字**",
  "*斜体文字*",
  "***粗斜体***",
  "~~删除线~~",
  "<u>下划线</u>",
  "`行内代码`",
  "",
  "> 引用文本",
  ">> 嵌套引用",
  "",
  "---",
  "",
  "- 无序列表项",
  "- 无序列表项",
  "  - 二级子项",
  "- [x] 已完成任务",
  "- [ ] 待完成任务",
  "",
  "1. 有序列表第一项",
  "2. 有序列表第二项",
  "   1. 有序子项",
  "",
  '[链接名称](shturl.cc/5ZJst "鼠标悬浮提示文字")',
  '![图片描述](https://xxx.png "悬浮提示")',
  "",
  "```python",
  "# 代码块，修改后面 python 为 js/bash/go 等",
  'print("Hello Markdown")',
  "```",
].join("\n");

export function NoteMarkdownGuide({ open, onClose }: { open: boolean; onClose: () => void }) {
  const sourceRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const syncing = useRef(false);

  function syncScroll(from: HTMLElement | null, to: HTMLElement | null) {
    if (!from || !to || syncing.current) return;
    const fromMax = from.scrollHeight - from.clientHeight;
    const toMax = to.scrollHeight - to.clientHeight;
    if (fromMax <= 0 || toMax <= 0) return;
    const ratio = Math.min(1, Math.max(0, from.scrollTop / fromMax));
    syncing.current = true;
    to.scrollTop = ratio * toMax;
    // Clear the guard after the programmatic scroll has been delivered.
    requestAnimationFrame(() => requestAnimationFrame(() => { syncing.current = false; }));
  }

  function handleScroll(event: UIEvent<HTMLElement>) {
    const from = event.currentTarget;
    const to = from === sourceRef.current ? previewRef.current : sourceRef.current;
    syncScroll(from, to);
  }

  return <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <DialogContent className="note-markdown-guide" initialFocus="content">
      <DialogHeader title="Markdown 语法示例" description="支持 GitHub 风格 Markdown，左侧为语法示例，右侧为渲染效果。可选中并复制示例文本。" />
      <div className="note-markdown-guide-body">
        <section className="note-markdown-guide-pane" aria-label="Markdown 语法示例">
          <div className="note-markdown-guide-label">示例</div>
          <div ref={sourceRef} className="note-markdown-guide-source" onScroll={handleScroll}>{markdownExample}</div>
        </section>
        <section className="note-markdown-guide-pane" aria-label="Markdown 渲染预览">
          <div className="note-markdown-guide-label">预览</div>
          <div ref={previewRef} className="note-markdown-guide-preview" onScroll={handleScroll}><NoteMarkdown body={markdownExample} /></div>
        </section>
      </div>
    </DialogContent>
  </Dialog>;
}
