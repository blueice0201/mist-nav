import { applyEdits, createScanner, format, visit } from "jsonc-parser";

export type JsonAction = "format" | "compact" | "escape" | "unescape";

function readJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    visit(text, {
      onError(_code, _offset, _length, line, column) {
        throw new Error(`${label}第 ${line + 1} 行，第 ${column + 1} 列存在语法错误`);
      },
    }, { disallowComments: true, allowTrailingComma: false });
    throw new Error(`${label}格式无效`);
  }
}

export function validateJson(text: string, label = "输入的 JSON ") {
  readJson(text, label);
}

function readEscapedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    if (!text.includes("\\")) return readJson(text, "输入的 JSON ");

    // The paste may contain real line breaks even though its quotes are escaped.
    const fragment = text.replace(/[\t\r\n]/g, character => JSON.stringify(character).slice(1, -1));
    try {
      return JSON.parse('"' + fragment + '"');
    } catch {
      // Some sources also double each backslash. Detect that across the original text.
      const backslashRuns = text.match(/\\+/g) ?? [];
      if (backslashRuns.every(run => run.length % 2 === 0)) {
        const normalized = fragment.replace(/\\\\/g, "\\");
        return readJson('"' + normalized + '"', "输入的 JSON ");
      }
      return readJson(text, "输入的 JSON ");
    }
  }
}

export function transformJson(text: string, action: JsonAction): string {
  if (action === "unescape") {
    const value = readEscapedJson(text);
    if (typeof value !== "string") throw new Error("请输入转义后的 JSON 文本");
    readJson(value, "解转义后的 JSON ");
    return value;
  }
  validateJson(text);
  if (action === "format") {
    return applyEdits(text, format(text, undefined, { insertSpaces: true, tabSize: 2, eol: "\n" })).trim();
  }
  // Copy original tokens so large integers, escapes and duplicate keys survive.
  const scanner = createScanner(text, true);
  const tokens: string[] = [];
  while (scanner.getPosition() < text.length) {
    scanner.scan();
    tokens.push(text.slice(scanner.getTokenOffset(), scanner.getPosition()));
  }
  const compact = tokens.join("");
  return action === "escape" ? JSON.stringify(compact) : compact;
}
