"use client";

import { useEffect, useId, useState } from "react";
import { Check, ChevronDown, ChevronUp, CircleAlert, Copy, Maximize } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTrigger } from "@/components/ui/dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { copyText } from "@/lib/clipboard";

function CopyCodeButton({ code }: { code: string }) {
  const [result, setResult] = useState<{ copied: boolean }>();
  useEffect(() => {
    if (!result) return;
    const timeout = window.setTimeout(() => setResult(undefined), 2400);
    return () => window.clearTimeout(timeout);
  }, [result]);

  const Icon = result ? (result.copied ? Check : CircleAlert) : Copy;
  const status = result ? (result.copied ? "代码已复制" : "复制失败，请手动复制代码") : "";
  return <>
    <Tooltip content={status || "复制代码"}>
      <button type="button" className="note-code-button" aria-label="复制代码" disabled={!code}
        onClick={async () => setResult({ copied: await copyText(code, "代码") })}><Icon size={16} aria-hidden="true" /></button>
    </Tooltip>
    <span className="sr-only" role="status">{status}</span>
  </>;
}

export function NoteCodeBlock({ label, code }: { label: string; code: string }) {
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const toggleLabel = expanded ? "收起代码" : "展开代码";
  const ExpandIcon = expanded ? ChevronUp : ChevronDown;

  return <div className="note-code-block">
    <div className="note-code-bar">
      <span className="note-code-language" title={label}>{label}</span>
      <Tooltip content={toggleLabel}>
        <button type="button" className="note-code-button" aria-label={toggleLabel}
          aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)}><ExpandIcon size={17} aria-hidden="true" /></button>
      </Tooltip>
      <CopyCodeButton code={code} />
      <Dialog>
        <Tooltip content="全屏查看代码"><DialogTrigger asChild>
          <button type="button" className="note-code-button" aria-label="全屏查看代码"><Maximize size={16} aria-hidden="true" /></button>
        </DialogTrigger></Tooltip>
        <DialogContent className="note-code-dialog" overlayClassName="note-code-overlay" initialFocus="content">
          <DialogHeader title={label === "代码块" ? label : `代码块 · ${label}`} action={<CopyCodeButton code={code} />} />
          <pre className="note-code-content" tabIndex={0}><code>{code}</code></pre>
        </DialogContent>
      </Dialog>
    </div>
    <div id={bodyId} hidden={!expanded}>
      {expanded && <pre className="note-code-content" tabIndex={0}><code>{code}</code></pre>}
    </div>
  </div>;
}
