import dynamic from "next/dynamic";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type Ref } from "react";
import { CaseSensitive, ChevronDown, Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { bytesToBase64, bytesToHex } from "@/lib/byte-encoding";
import { generateAes, generateRsa, maxHexLength, randomHex, type AesMode } from "@/lib/tool-keys";
import { JsonWorkspace } from "./json-workspace";
import { CopyButton, ToolError, ToolTextarea } from "./tool-controls";

function RandomTool() {
  const [length, setLength] = useState("64");
  const [output, setOutput] = useState("");
  const [uppercase, setUppercase] = useState(false);
  const [error, setError] = useState("");
  const result = uppercase ? output.toUpperCase() : output;

  function changeLength(value: string) { setLength(value); setOutput(""); setError(""); }
  function generate() {
    try { setOutput(randomHex(Number(length))); setError(""); }
    catch (err) { setError(err instanceof Error ? err.message : "生成失败"); }
  }
  return <>
    <div className="random-length-row">
      <div className="tool-actions">
        <label>字符长度
          <Input className="random-length-input" type="number" min={1} max={maxHexLength} value={length} onChange={e => changeLength(e.target.value)} />
        </label>
        {[32, 64, 128].map(size => (
          <Button key={size} size="sm" variant="outline" aria-pressed={length === String(size)} onClick={() => changeLength(String(size))}>{size} 字符</Button>
        ))}
      </div>
      <Button size="sm" onClick={generate}>{output ? "重新生成" : "生成随机字符"}</Button>
    </div>
    {Number(length) % 2 === 1 && <p className="tool-help">解码为完整字节时，请选择偶数长度。</p>}
    <ToolError message={error} />
    <div className="random-result">
      <div className="random-result-heading">
        <label htmlFor="random-result">随机字符</label>
        <Button type="button" size="icon" variant={uppercase ? "secondary" : "outline"} disabled={!output}
          aria-label="大写结果" aria-pressed={uppercase} aria-controls="random-result"
          title={uppercase ? "转为小写" : "转为大写"} onClick={() => setUppercase(value => !value)}>
          <CaseSensitive size={17} aria-hidden="true" />
        </Button>
      </div>
      <ToolTextarea id="random-result" readOnly value={result} placeholder="生成的随机字符将在此显示..." rows={3} />
    </div>
    <CopyButton value={result} label="结果" />
  </>;
}

function useKeyGeneration<T>() {
  const [value, setValue] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function clear() { setValue(null); setError(""); }
  async function generate(makeKey: () => Promise<T>) {
    clear();
    setBusy(true);
    try { setValue(await makeKey()); }
    catch (err) { setError(err instanceof Error ? err.message : "无法生成密钥"); }
    finally { setBusy(false); }
  }
  return { value, busy, error, clear, generate };
}

const aesModeOptions = [
  { value: "AES-GCM", label: "AES-256-GCM" },
  { value: "AES-CBC", label: "AES-256-CBC" },
];

const aesEncodingOptions = [
  { value: "hex", label: "十六进制" },
  { value: "base64", label: "Base64" },
];

function AesTool() {
  const [mode, setMode] = useState<AesMode>("AES-GCM");
  const [encoding, setEncoding] = useState("hex");
  const key = useKeyGeneration<Uint8Array>();
  const text = key.value ? (encoding === "hex" ? bytesToHex(key.value) : bytesToBase64(key.value)) : "";

  function changeMode(value: string) {
    if (value === mode) return;
    setMode(value as AesMode);
    key.clear();
  }

  return <>
    <div className="tool-options">
      <div className="tool-option">
        <span>算法</span>
        <SearchSelect label="算法" value={mode} onValueChange={changeMode} options={aesModeOptions}
          disabled={key.busy} searchable={false} contentClassName="tool-option-menu" />
      </div>
      <div className="tool-option">
        <span>输出编码</span>
        <SearchSelect label="输出编码" value={encoding} onValueChange={setEncoding} options={aesEncodingOptions}
          searchable={false} contentClassName="tool-option-menu" />
      </div>
    </div>
    <label><span id="aes-result-label">密钥（32 字节）</span><ToolTextarea aria-labelledby="aes-result-label" value={text} placeholder="生成密钥将在此显示..." readOnly rows={3} /></label>
    <div className="tool-actions">
      <Button size="sm" disabled={key.busy} onClick={() => void key.generate(() => generateAes(mode))}>{key.busy ? "正在生成…" : key.value ? "重新生成" : "生成密钥"}</Button>
      <CopyButton value={text} label="密钥" />
    </div>
    <ToolError message={key.error} />
  </>;
}

const rsaFormatOptions = [
  { value: "pem", label: "PEM (.pem)" },
  { value: "der", label: "DER (.der)" },
];
const rsaPublicFormatOptions = [...rsaFormatOptions, { value: "pub", label: "OpenSSH (.pub)" }];
const rsaPrivateFormatOptions = [...rsaFormatOptions, { value: "p12", label: "PKCS#12 (.p12)" }];

function downloadKey(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Pkcs12Download({ privateKey, disabled }: { privateKey: string; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function changeOpen(next: boolean) {
    if (busy) return;
    setError("");
    setOpen(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || disabled) return;
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    setError("");
    setBusy(true);
    try {
      const { rsaPrivateKeyToPkcs12 } = await import("@/lib/rsa-key-export");
      const pfx = rsaPrivateKeyToPkcs12(privateKey, password);
      downloadKey(new Blob([pfx], { type: "application/pkcs12" }), "rsa-private.p12");
      setOpen(false);
    } catch (error) {
      setError(error instanceof Error ? error.message : "生成 PKCS#12 文件失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild>
      <Button variant="outline" size="sm" disabled={disabled}><Download size={14} />下载私钥（.p12）</Button>
    </DialogTrigger>
    <DialogContent>
      <DialogHeader title="下载 PKCS#12 私钥" description="文件包含密码保护的私钥。导入时需要此密码。" closeDisabled={busy} />
      <form className="form-stack" aria-busy={busy} onSubmit={submit}>
        <label className="field">文件密码
          <Input type="password" name="password" autoComplete="new-password" required readOnly={busy}
            pattern={String.raw`[\x20-\x7e]+`} title="使用英文字符、数字或符号" />
          <span className="field-help">使用英文字符、数字或符号。</span>
        </label>
        <ToolError message={error} />
        <div className="dialog-actions">
          <DialogClose asChild><Button type="button" variant="ghost" disabled={busy}>取消</Button></DialogClose>
          <Button type="submit" disabled={busy}>{busy ? "正在生成…" : "下载 .p12"}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

function RsaKeyOutput({ value = "", der, kind, fieldRef }: {
  value?: string; der?: ArrayBuffer; kind: "public" | "private"; fieldRef?: Ref<HTMLTextAreaElement>;
}) {
  const [format, setFormat] = useState("pem");
  const [exporting, setExporting] = useState(false);
  const label = kind === "public" ? "公钥" : "私钥";
  const options = kind === "public" ? rsaPublicFormatOptions : rsaPrivateFormatOptions;

  async function download() {
    if (!der || exporting) return;
    if (format === "pub") {
      setExporting(true);
      try {
        const { rsaPublicKeyToOpenSsh } = await import("@/lib/rsa-key-export");
        downloadKey(new Blob([rsaPublicKeyToOpenSsh(value)], { type: "text/plain" }), "rsa-public.pub");
      } catch {
        toast.error("生成 OpenSSH 公钥失败，请重试");
      } finally {
        setExporting(false);
      }
      return;
    }
    const blob = format === "der"
      ? new Blob([der], { type: "application/octet-stream" })
      : new Blob([value], { type: "application/x-pem-file" });
    downloadKey(blob, `rsa-${kind}.${format}`);
  }

  return <div className="tool-rsa-output" data-key-kind={kind}>
    <ToolTextarea ref={fieldRef} aria-label={label} readOnly value={value} placeholder={`生成的${label}将在此显示…`} rows={12} />
    <div className="tool-actions">
      <CopyButton value={value} label={label} />
      <div className="tool-key-download">
        {format === "p12" ? <Pkcs12Download privateKey={value} disabled={!der} /> : (
          <Button variant="outline" size="sm" disabled={!der || exporting} onClick={() => void download()}>
            <Download size={14} />下载{label}（.{format}）
          </Button>
        )}
        <SearchSelect label={`${label}下载格式`} value={format} onValueChange={setFormat} options={options}
          triggerIcon={<ChevronDown size={14} className="select-chevron" aria-hidden="true" />}
          disabled={!der || exporting} searchable={false} align="end" contentClassName="tool-option-menu tool-key-format-menu" />
      </div>
    </div>
  </div>;
}

const rsaSizeOptions = [2048, 3072, 4096].map(bits => ({ value: String(bits), label: `${bits} 位` }));

function RsaTool() {
  const [bits, setBits] = useState(3072);
  const pair = useKeyGeneration<Awaited<ReturnType<typeof generateRsa>>>();
  const keysRef = useRef<HTMLDivElement>(null);
  const publicFieldRef = useRef<HTMLTextAreaElement>(null);
  const publicKey = pair.value?.publicKey;

  useLayoutEffect(() => {
    const keys = keysRef.current;
    const field = publicFieldRef.current;
    if (!keys || !field) return;

    const nativeSizing = CSS.supports("field-sizing", "content");
    let lastWidth: number | undefined;
    const syncHeight = () => {
      const width = field.offsetWidth;
      if (!nativeSizing && width !== lastWidth) {
        field.style.height = "auto";
        const { scrollHeight, offsetHeight, clientHeight } = field;
        field.style.height = `${scrollHeight + offsetHeight - clientHeight}px`;
        lastWidth = width;
      }
      keys.style.setProperty("--rsa-public-key-height", `${field.getBoundingClientRect().height}px`);
    };

    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(field);
    return () => observer.disconnect();
  }, [publicKey]);

  function changeBits(value: string) {
    const nextBits = Number(value);
    if (nextBits === bits) return;
    setBits(nextBits);
    pair.clear();
  }

  return <>
    <div className="tool-rsa-controls">
      <div className="tool-option tool-rsa-option">
        <span>密钥长度</span>
        <SearchSelect label="密钥长度" value={String(bits)} onValueChange={changeBits} options={rsaSizeOptions}
          disabled={pair.busy} searchable={false} contentClassName="tool-option-menu" />
      </div>
      <Button size="sm" disabled={pair.busy} onClick={() => void pair.generate(() => generateRsa(bits))}>{pair.busy ? "正在生成…" : pair.value ? "重新生成" : "生成密钥对"}</Button>
    </div>
    <ToolError message={pair.error} />
    <div className="tool-rsa-keys" ref={keysRef}>
      <section aria-labelledby="rsa-public-key-heading">
        <h2 id="rsa-public-key-heading">公钥（SPKI PEM）</h2>
        <RsaKeyOutput value={publicKey} der={pair.value?.publicKeyDer} kind="public" fieldRef={publicFieldRef} />
      </section>
      <section aria-labelledby="rsa-private-key-heading">
        <h2 id="rsa-private-key-heading">私钥（PKCS#8 PEM，明文）</h2>
        <RsaKeyOutput value={pair.value?.privateKey} der={pair.value?.privateKeyDer} kind="private" />
      </section>
    </div>
  </>;
}

const HashTool = dynamic(() => import("./hash-tool"));
const TimestampTool = dynamic(() => import("./timestamp-tool"), { ssr: false });
const UrlCodecTool = dynamic(() => import("./url-codec-tool"));
const panels = { json: JsonWorkspace, random: RandomTool, aes: AesTool, rsa: RsaTool, hash: HashTool, timestamp: TimestampTool, "url-codec": UrlCodecTool };
type ToolId = keyof typeof panels;

export default function ToolPanel({ id, title, tools, onSelectTool }: {
  id: ToolId; title: string; tools: readonly { id: ToolId; label: string }[]; onSelectTool: (id: ToolId) => void;
}) {
  const [pointerFocus, setPointerFocus] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusOnSwitch = useRef(false);
  const Panel = panels[id];

  useEffect(() => {
    if (!focusOnSwitch.current) return;
    focusOnSwitch.current = false;
    heading.current?.focus({ preventScroll: true });
  }, [id]);

  return <section className="workspace-tool">
    <header className="workspace-tool-heading">
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      <nav className="workspace-tool-shortcuts" aria-label="工具快捷切换">
        {tools.filter(tool => tool.id !== id).map(tool => (
          <button key={tool.id} type="button" onClick={() => { focusOnSwitch.current = true; onSelectTool(tool.id); }}>
            {tool.label}
          </button>
        ))}
      </nav>
    </header>
    <div className="tool-content" data-pointer-focus={pointerFocus || undefined}
      onPointerDownCapture={() => setPointerFocus(true)}
      onKeyDownCapture={event => { if (event.key === "Tab") setPointerFocus(false); }}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPointerFocus(false); }}>
      <Panel />
    </div>
  </section>;
}
