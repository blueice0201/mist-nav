import { useState } from "react";
import { Button } from "@/components/ui/button";
import { suggestUrlAction, transformFullUrl, transformUrl, type UrlCodecAction, type UrlCodecMode } from "@/lib/url-codec";
import { CopyButton, ToolError, ToolTextarea } from "./tool-controls";

const modes = [
  { id: "component", label: "URL 组件（空格用 %20）" },
  { id: "form", label: "表单（空格用 +）" },
] as const;

const actions = [
  { id: "encode", label: "编码" },
  { id: "decode", label: "解码" },
] as const;

export default function UrlCodecTool() {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<UrlCodecMode>("component");
  const [preserveDomain, setPreserveDomain] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const transform = preserveDomain ? transformFullUrl : transformUrl;
  const suggestedAction = suggestUrlAction(text, mode, transform);

  function clearResult() {
    setResult("");
    setError("");
  }

  function convert(action: UrlCodecAction) {
    try {
      setResult(transform(text, action, mode));
      setError("");
    } catch (cause) {
      setResult("");
      if (preserveDomain && cause instanceof TypeError) {
        setError("请先输入有效的网址，例如 https://example.com/中文。");
        return;
      }
      setError(action === "decode"
        ? "解码失败。请检查 % 后是否有两位十六进制数字，以及编码内容是否为有效的 UTF-8。"
        : "编码失败。请检查输入是否含有无效的 Unicode 字符。");
    }
  }

  return <>
    <div className="tool-actions url-codec-settings" role="group" aria-label="转换设置">
      {modes.map(option => (
        <Button key={option.id} type="button" size="sm" variant="outline" aria-pressed={mode === option.id} onClick={() => {
          if (mode === option.id) return;
          setMode(option.id);
          clearResult();
        }}>{option.label}</Button>
      ))}
      <Button type="button" size="sm" variant="ghost" role="switch" aria-checked={preserveDomain} onClick={() => {
        setPreserveDomain(value => !value);
        clearResult();
      }}>
        保留基础域名
        <span className="appearance-switch" aria-hidden="true"><span /></span>
      </Button>
    </div>
    <label>输入文本
      <ToolTextarea rows={5} value={text} placeholder={preserveDomain ? "输入网址，例如 https://example.com/中文?q=你好" : "输入参数值或粘贴已编码的文本…"} onChange={event => {
        setText(event.target.value);
        clearResult();
      }} />
    </label>
    <div className="tool-actions url-codec-actions">
      {actions.map(action => {
        const suggested = suggestedAction === action.id;
        return <Button key={action.id} type="button" size="sm" variant="outline" disabled={!text}
          data-suggested={suggested || undefined} aria-description={suggested ? "根据输入推荐" : undefined}
          onClick={() => convert(action.id)}>{action.label}</Button>;
      })}
    </div>
    <ToolError message={error} />
    <label>转换结果
      <ToolTextarea rows={5} value={result} readOnly placeholder="转换结果将在此显示…" />
    </label>
    <CopyButton value={result} label="结果" />
  </>;
}
