import { useState } from "react";
import { Button } from "@/components/ui/button";
import { hashAlgorithms, hashText, type HashAlgorithm } from "@/lib/text-hash";
import { CopyButton, ToolError, ToolTextarea } from "./tool-controls";

const algorithms = Object.keys(hashAlgorithms) as HashAlgorithm[];

export default function HashTool() {
  const [text, setText] = useState("");
  const [algorithm, setAlgorithm] = useState<HashAlgorithm>("SHA-256");
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function changeText(value: string) {
    setText(value);
    setResult("");
    setError("");
  }

  async function generate() {
    setBusy(true);
    setError("");
    try {
      setResult(await hashText(text, algorithm));
    } catch {
      setResult("");
      setError("无法生成哈希值，请重试。");
    } finally {
      setBusy(false);
    }
  }

  return <>
    <label>输入文本
      <ToolTextarea rows={5} value={text} disabled={busy} placeholder="输入或粘贴文本…" onChange={event => changeText(event.target.value)} />
    </label>
    <div className="hash-algorithms" role="group" aria-labelledby="hash-algorithm-heading">
      <h2 id="hash-algorithm-heading">哈希算法</h2>
      <div className="tool-actions">
        {algorithms.map(option => <Button key={option} size="sm" variant="outline" disabled={busy} aria-pressed={algorithm === option} onClick={() => {
          if (option === algorithm) return;
          setAlgorithm(option);
          setResult("");
          setError("");
        }}>{option}</Button>)}
        <div className="hash-generate">
          <Button size="sm" disabled={busy} onClick={() => void generate()}>{busy ? "生成中…" : "生成哈希值"}</Button>
        </div>
      </div>
    </div>
    <ToolError message={error} />
    <label><span role="status">{result ? `${algorithm} 哈希值已生成` : "哈希值"}</span>
      <ToolTextarea rows={3} value={result} readOnly placeholder="生成的哈希值将在此显示…" />
    </label>
    <CopyButton value={result} label="哈希值" />
  </>;
}
