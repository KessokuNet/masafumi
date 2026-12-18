/**
 * Lightweight, zero-overhead syntax highlighter for the read-only FileViewer.
 * Returns typed tokens per line so React renders safe <span> elements with
 * crisp light & dark theme colors (no Monaco DOM or touch overhead on mobile).
 */

import { extOf } from "@/lib/files";

export type TokenKind =
  | "plain"
  | "comment"
  | "keyword"
  | "string"
  | "number"
  | "key"
  | "section"
  | "punctuation"
  | "logInfo"
  | "logWarn"
  | "logError";

export interface HighlightToken {
  kind: TokenKind;
  text: string;
}

export const TOKEN_CLASSES: Record<TokenKind, string> = {
  plain: "text-foreground",
  comment: "italic text-zinc-500 dark:text-zinc-400",
  keyword: "font-medium text-purple-700 dark:text-purple-400",
  string: "text-emerald-700 dark:text-emerald-400",
  number: "text-amber-700 dark:text-amber-400",
  key: "text-sky-700 dark:text-sky-400",
  section: "font-semibold text-orange-700 dark:text-orange-400",
  punctuation: "text-zinc-500 dark:text-zinc-400",
  logInfo: "text-sky-700 dark:text-sky-400",
  logWarn: "font-medium text-amber-700 dark:text-amber-400",
  logError: "font-semibold text-red-600 dark:text-red-400",
};

const CODE_KEYWORDS = new Set([
  "true",
  "false",
  "null",
  "undefined",
  "const",
  "let",
  "var",
  "function",
  "return",
  "if",
  "else",
  "for",
  "while",
  "switch",
  "case",
  "break",
  "continue",
  "import",
  "export",
  "from",
  "default",
  "class",
  "public",
  "private",
  "protected",
  "static",
  "void",
  "new",
  "try",
  "catch",
  "finally",
  "throw",
  "async",
  "await",
  "type",
  "interface",
  "extends",
  "implements",
  "then",
  "fi",
  "do",
  "done",
  "esac",
  "echo",
  "exit",
]);

function highlightValue(raw: string): HighlightToken[] {
  const trimmed = raw.trim();
  if (!trimmed) return [{ kind: "plain", text: raw }];
  const lower = trimmed.toLowerCase();
  if (lower === "true" || lower === "false" || lower === "null" || lower === "unset" || lower === "banned") {
    return [{ kind: "keyword", text: raw }];
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return [{ kind: "number", text: raw }];
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return [{ kind: "string", text: raw }];
  }
  return [{ kind: "string", text: raw }];
}

function highlightIniLine(line: string): HighlightToken[] {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("#") || trimmed.startsWith(";")) {
    return [{ kind: "comment", text: line }];
  }
  if (trimmed.startsWith("[") && trimmed.trimEnd().endsWith("]")) {
    return [{ kind: "section", text: line }];
  }
  const eqIdx = line.indexOf("=");
  if (eqIdx > 0) {
    const key = line.slice(0, eqIdx);
    const val = line.slice(eqIdx + 1);
    return [
      { kind: "key", text: key },
      { kind: "punctuation", text: "=" },
      ...highlightValue(val),
    ];
  }
  return [{ kind: "plain", text: line }];
}

function highlightYamlLine(line: string): HighlightToken[] {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("#")) {
    return [{ kind: "comment", text: line }];
  }
  const match = line.match(/^(\s*(?:-\s+)?)([^:#]+?)(:)(\s*)(.*)$/);
  if (match) {
    const [, prefix, key, colon, space, rest] = match;
    const tokens: HighlightToken[] = [];
    if (prefix) tokens.push({ kind: "punctuation", text: prefix });
    tokens.push({ kind: "key", text: key });
    tokens.push({ kind: "punctuation", text: colon });
    if (space) tokens.push({ kind: "plain", text: space });
    if (rest) {
      if (rest.trimStart().startsWith("#")) {
        tokens.push({ kind: "comment", text: rest });
      } else {
        tokens.push(...highlightValue(rest));
      }
    }
    return tokens;
  }
  return [{ kind: "plain", text: line }];
}

function highlightJsonLine(line: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const regex =
    /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(line)) !== null) {
    if (m.index > last) {
      tokens.push({ kind: "plain", text: line.slice(last, m.index) });
    }
    if (m[1] !== undefined) {
      if (m[2]) {
        tokens.push({ kind: "key", text: m[1] });
        tokens.push({ kind: "punctuation", text: m[2] });
      } else {
        tokens.push({ kind: "string", text: m[1] });
      }
    } else if (m[3] !== undefined) {
      tokens.push({ kind: "keyword", text: m[3] });
    } else if (/^[-0-9]/.test(m[0])) {
      tokens.push({ kind: "number", text: m[0] });
    } else {
      tokens.push({ kind: "punctuation", text: m[0] });
    }
    last = regex.lastIndex;
  }
  if (last < line.length) {
    tokens.push({ kind: "plain", text: line.slice(last) });
  }
  return tokens;
}

function highlightCodeLine(line: string, isShell: boolean): HighlightToken[] {
  const trimmed = line.trimStart();
  if ((isShell && trimmed.startsWith("#")) || (!isShell && trimmed.startsWith("//"))) {
    return [{ kind: "comment", text: line }];
  }
  const tokens: HighlightToken[] = [];
  const regex =
    /(\/\/.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(line)) !== null) {
    if (m.index > last) {
      tokens.push({ kind: "plain", text: line.slice(last, m.index) });
    }
    const tok = m[0];
    if (tok.startsWith("//") || tok.startsWith("/*")) {
      tokens.push({ kind: "comment", text: tok });
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
      tokens.push({ kind: "string", text: tok });
    } else if (/^\d/.test(tok)) {
      tokens.push({ kind: "number", text: tok });
    } else if (CODE_KEYWORDS.has(tok)) {
      tokens.push({ kind: "keyword", text: tok });
    } else {
      tokens.push({ kind: "plain", text: tok });
    }
    last = regex.lastIndex;
  }
  if (last < line.length) {
    tokens.push({ kind: "plain", text: line.slice(last) });
  }
  return tokens;
}

function highlightCssLine(line: string): HighlightToken[] {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("*/")) {
    return [{ kind: "comment", text: line }];
  }
  const propMatch = line.match(/^(\s*)([a-zA-Z-]+)(\s*:\s*)(.+?)(;?)$/);
  if (propMatch) {
    const [, indent, prop, colon, val, semi] = propMatch;
    return [
      { kind: "plain", text: indent },
      { kind: "key", text: prop },
      { kind: "punctuation", text: colon },
      { kind: "string", text: val },
      ...(semi ? [{ kind: "punctuation" as const, text: semi }] : []),
    ];
  }
  if (trimmed.endsWith("{") || trimmed === "}") {
    return [{ kind: "section", text: line }];
  }
  return [{ kind: "plain", text: line }];
}

function highlightLogLine(line: string): HighlightToken[] {
  const m = line.match(/^(\[\d{2}:\d{2}:\d{2}\]\s*)?(\[[^\]]+\]:\s*)(.*)$/);
  if (!m) {
    if (/\b(ERROR|FATAL|Exception)\b/.test(line)) return [{ kind: "logError", text: line }];
    if (/\bWARN\b/.test(line)) return [{ kind: "logWarn", text: line }];
    return [{ kind: "plain", text: line }];
  }
  const [, ts, tag, rest] = m;
  const tagKind: TokenKind = /ERROR|FATAL/i.test(tag)
    ? "logError"
    : /WARN/i.test(tag)
      ? "logWarn"
      : "logInfo";
  const tokens: HighlightToken[] = [];
  if (ts) tokens.push({ kind: "punctuation", text: ts });
  tokens.push({ kind: tagKind, text: tag });
  tokens.push({
    kind: tagKind === "logError" ? "logError" : "plain",
    text: rest,
  });
  return tokens;
}

function highlightMarkdownLine(line: string): HighlightToken[] {
  if (/^\s*#{1,6}\s/.test(line)) return [{ kind: "section", text: line }];
  if (/^\s*```/.test(line)) return [{ kind: "comment", text: line }];
  if (/^\s*[-*+]\s/.test(line)) {
    const idx = line.search(/[-*+]/);
    return [
      { kind: "punctuation", text: line.slice(0, idx + 1) },
      { kind: "plain", text: line.slice(idx + 1) },
    ];
  }
  return [{ kind: "plain", text: line }];
}

export function highlightLines(path: string, content: string): HighlightToken[][] {
  const ext = extOf(path);
  const lines = content.split(/\r?\n/);
  return lines.map((line) => {
    switch (ext) {
      case "json":
      case "jsonc":
      case "json5":
        return highlightJsonLine(line);
      case "yaml":
      case "yml":
        return highlightYamlLine(line);
      case "ini":
      case "cfg":
      case "conf":
      case "properties":
      case "toml":
        return highlightIniLine(line);
      case "css":
        return highlightCssLine(line);
      case "js":
      case "ts":
      case "java":
        return highlightCodeLine(line, false);
      case "sh":
        return highlightCodeLine(line, true);
      case "md":
        return highlightMarkdownLine(line);
      case "log":
        return highlightLogLine(line);
      default:
        return [{ kind: "plain", text: line }];
    }
  });
}
