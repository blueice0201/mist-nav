import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { compareJson, inspectJson, jsonChildren, jsonNodeText, searchJsonFields, sortJsonFields, type JsonChange, type JsonDocument } from "@/lib/json-inspect";
import { transformJson, validateJson, type JsonAction } from "@/lib/json-tool";
import { CopyButton, ToolTextarea } from "./tool-controls";

const jsonActions: { action: JsonAction; label: string }[] = [
  { action: "format", label: "格式化" }, { action: "compact", label: "压缩" },
  { action: "escape", label: "转为字符串（转义）" }, { action: "unescape", label: "解转义" },
];

const modes = [
  { value: "convert", label: "转换" },
  { value: "tree", label: "树形查看" },
  { value: "search", label: "字段搜索与提取" },
  { value: "compare", label: "JSON 对比" },
] as const;

type Mode = typeof modes[number]["value"];
type Result =
  | { kind: "text"; text: string }
  | { kind: "tree"; document: JsonDocument }
  | { kind: "matches"; matches: ReturnType<typeof searchJsonFields> }
  | { kind: "changes"; changes: JsonChange[] };

function JsonTreeNode({ document, node, name, defaultOpen = false }: {
  document: JsonDocument; node: JsonDocument["root"]; name: string; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (node.type !== "object" && node.type !== "array") {
    return <div className="json-tree-value"><b>{name}</b><span>{jsonNodeText(document, node)}</span></div>;
  }

  const count = node.children?.length ?? 0;
  const summary = node.type === "array" ? "[" + count + "]" : "{" + count + "}";
  if (!count) {
    return <div className="json-tree-value"><b>{name}</b><span>{jsonNodeText(document, node)}</span></div>;
  }
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><b>{name}</b><span className="json-count">{summary}</span></summary>
    {open && <div className="json-tree-children">
      {jsonChildren(node).map(([key, child]) => (
        <JsonTreeNode key={child.offset} document={document} node={child} name={typeof key === "number" ? "[" + key + "]" : JSON.stringify(key)} />
      ))}
    </div>}
  </details>;
}

const changeLabels = { added: "新增", removed: "删除", changed: "修改" } satisfies Record<JsonChange["kind"], string>;

function JsonDiff({ changes }: { changes: JsonChange[] }) {
  if (!changes.length) return <p className="tool-help" role="status">两个 JSON 的内容一致。</p>;

  return <section className="json-diff" aria-label="对比结果">
    <p className="tool-help" role="status">{changes.length} 处差异</p>
    <ol className="json-result-list">
      {changes.map(({ path, kind, before, after }, index) => <li key={index}>
        <div className="json-result-heading">
          <span className="json-change-label" data-kind={kind}>{changeLabels[kind]}</span><code>{path}</code>
        </div>
        <div className="json-diff-values">
          {before !== undefined && <div><span>原值</span><pre>{before}</pre></div>}
          {after !== undefined && <div><span>新值</span><pre>{after}</pre></div>}
        </div>
      </li>)}
    </ol>
  </section>;
}

export function JsonWorkspace() {
  const [mode, setMode] = useState<Mode>("convert");
  const [input, setInput] = useState("");
  const [comparison, setComparison] = useState("");
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Result | null>(null);

  function run(operation: () => Result | null, successMessage?: string) {
    try {
      setResult(operation());
      if (successMessage) toast.success(successMessage, { id: "json-feedback" });
      else toast.dismiss("json-feedback");
    } catch (error) {
      setResult(null);
      toast.error(error instanceof Error ? error.message : "无法处理输入", { id: "json-feedback" });
    }
  }

  const output = result?.kind === "text" ? result.text : "";
  const matches = result?.kind === "matches" ? result.matches : null;
  const extracted = matches?.length === 1 ? matches[0].value : matches?.length ? "[" + matches.map(item => item.value).join(",") + "]" : "";
  const tree = result?.kind === "tree" ? result.document : null;

  return <>
    <div className="tool-actions json-mode-switch" role="group" aria-label="JSON 功能">
      {modes.map(({ value, label }) => <Button key={value} variant="ghost" size="sm" aria-pressed={mode === value}
        onClick={() => { if (mode !== value) { setMode(value); setResult(null); } }}>{label}</Button>)}
    </div>

    {mode === "convert" && <div className="tool-actions">
      {jsonActions.map(({ action, label }) => <Button key={action} size="sm" variant={action === "format" ? "default" : "secondary"}
        onClick={() => run(() => ({ kind: "text", text: transformJson(input, action) }))}>{label}</Button>)}
      <Button size="sm" variant="secondary" onClick={() => run(() => { validateJson(input); return null; }, "JSON 语法正确。")}>语法校验</Button>
      <Button size="sm" variant="secondary" onClick={() => run(() => ({ kind: "text", text: sortJsonFields(input) }))}>字段排序</Button>
    </div>}
    {mode === "tree" && <Button size="sm" onClick={() => run(() => ({ kind: "tree", document: inspectJson(input) }))}>生成树形视图</Button>}
    {mode === "search" && <form className="tool-actions json-search" onSubmit={event => {
      event.preventDefault(); run(() => ({ kind: "matches", matches: searchJsonFields(input, query) }));
    }}>
      <input className="tool-field" aria-label="字段名或路径" value={query} placeholder="字段名或路径，如 $.items[*].id"
        onChange={event => { setQuery(event.target.value); setResult(null); }} />
      <Button size="sm" type="submit">搜索</Button>
    </form>}
    {mode === "compare" && <div className="tool-actions">
      <Button size="sm" onClick={() => run(() => ({ kind: "changes", changes: compareJson(input, comparison) }))}>开始对比</Button>
      <p className="tool-help">对象字段顺序忽略，数组按索引对比。</p>
    </div>}

    <div className="tool-editors">
      <div className="tool-editor">
        <div className="tool-editor-heading"><label htmlFor="json-input">{mode === "compare" ? "原始 JSON" : "输入"}</label></div>
        <ToolTextarea id="json-input" value={input}
          placeholder={mode === "convert" ? "粘贴 JSON 或转义后的 JSON 文本" : "粘贴 JSON"}
          onChange={event => { setInput(event.target.value); setResult(null); }} />
      </div>
      {mode === "compare" ? <div className="tool-editor">
        <div className="tool-editor-heading"><label htmlFor="json-comparison">修改后 JSON</label></div>
        <ToolTextarea id="json-comparison" value={comparison} placeholder="粘贴要对比的 JSON"
          onChange={event => { setComparison(event.target.value); setResult(null); }} />
      </div> : mode === "convert" ? <div className="tool-editor">
        <div className="tool-editor-heading"><label htmlFor="json-output">输出</label><CopyButton value={output} label="结果" /></div>
        <ToolTextarea id="json-output" readOnly value={output} />
      </div> : <div className="tool-editor">
        <div className="tool-editor-heading">
          <h2 id="json-structured-heading">{mode === "tree" ? "树形结构" : "匹配结果"}</h2>
          {mode === "search" && <CopyButton value={extracted} label="提取结果" />}
        </div>
        <div className="tool-field json-output-surface" role="region" aria-labelledby="json-structured-heading" tabIndex={0}>
          {mode === "tree" ? tree
            ? <div className="json-tree"><JsonTreeNode document={tree} node={tree.root} name="$" defaultOpen /></div>
            : <p className="tool-help">点击「生成树形视图」后可展开对象和数组。</p>
            : matches ? <>
              <p className="tool-help" role="status">{matches.length ? "匹配 " + matches.length + " 项" : "未找到匹配字段。"}</p>
              <ol className="json-result-list">
                {matches.map(({ path, value }, index) => <li key={index}>
                  <div className="json-result-heading"><code>{path}</code><CopyButton value={value} label="值" /></div>
                  <pre>{value}</pre>
                </li>)}
              </ol>
            </> : <p className="tool-help">输入字段名搜索，或用路径提取值。</p>}
        </div>
      </div>}
    </div>
    {result?.kind === "changes" && <JsonDiff changes={result.changes} />}
  </>;
}
