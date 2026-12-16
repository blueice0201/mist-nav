import type { ComponentProps } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/clipboard";

export function CopyButton({ value, label }: { value: string; label: string }) {
  return <Button variant="outline" size="sm" disabled={!value} onClick={() => void copyText(value, label)}>
    <Copy size={14} />复制{label}
  </Button>;
}

export function ToolError({ message }: { message: string }) {
  return message ? <p className="tool-error" role="alert">{message}</p> : null;
}

export function ToolTextarea(props: ComponentProps<"textarea">) {
  return <textarea {...props} className="tool-field" spellCheck={false} />;
}
