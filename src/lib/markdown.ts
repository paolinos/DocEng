/**
 * GFM pipe-table helpers for the Markdown preview.
 *
 * Kept free of React so they can be unit-tested in the plain node jest
 * environment, following the pattern of the other `src/lib` modules.
 */

export type TableAlignment = "left" | "center" | "right";

export interface MarkdownTable {
  header: string[];
  alignments: (TableAlignment | null)[];
  rows: string[][];
  /** Index of the first line after the table block. */
  nextIndex: number;
}

const DELIMITER_CELL = /^:?-+:?$/;

/** Split on pipes that are not escaped with a backslash. */
const UNESCAPED_PIPE = /(?<!\\)\|/;

/**
 * Splits a table row into trimmed cells, dropping one optional leading and
 * trailing pipe and unescaping `\|` sequences inside cells.
 */
export function splitRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) {
    text = text.slice(1);
  }
  if (text.endsWith("|") && !text.endsWith("\\|")) {
    text = text.slice(0, -1);
  }
  return text
    .split(UNESCAPED_PIPE)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

/**
 * True when the line is a table delimiter row such as `|---|:--:|---:|`.
 * A pipe is required, so plain `---` keeps meaning "thematic break".
 */
export function isDelimiterRow(line: string): boolean {
  if (!line.includes("|")) return false;

  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => DELIMITER_CELL.test(cell));
}

/** Alignment of each delimiter cell (`:---`, `:---:`, `---:`). */
export function cellAlignments(delimiterRow: string): (TableAlignment | null)[] {
  return splitRow(delimiterRow).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return null;
  });
}

/**
 * Parses a table starting at `start`: a header row containing a pipe followed
 * by a matching delimiter row, then body rows until the first blank or
 * pipe-free line. Returns null when the lines do not form a table.
 */
export function parseTableBlock(
  lines: string[],
  start: number,
): MarkdownTable | null {
  const headerLine = lines[start];
  const delimiterLine = lines[start + 1];
  if (headerLine === undefined || delimiterLine === undefined) return null;
  if (!headerLine.includes("|") || !isDelimiterRow(delimiterLine)) return null;

  const header = splitRow(headerLine);
  const alignments = cellAlignments(delimiterLine);
  if (header.length === 0 || alignments.length !== header.length) return null;

  const rows: string[][] = [];
  let index = start + 2;
  while (
    index < lines.length &&
    lines[index].includes("|") &&
    lines[index].trim() !== ""
  ) {
    rows.push(normalizeWidth(splitRow(lines[index]), header.length));
    index += 1;
  }

  return { header, alignments, rows, nextIndex: index };
}

/** GFM normalizes every row to the header column count. */
function normalizeWidth(cells: string[], width: number): string[] {
  if (cells.length === width) return cells;
  if (cells.length < width) {
    return [...cells, ...Array(width - cells.length).fill("")];
  }
  return cells.slice(0, width);
}

/**
 * Token grammar for `renderInline` in MarkdownPreview. Branch order matters:
 * images before links (the `!` form also matches the bare link branch) and
 * autolinks last. Kept here so the parsers below and the renderer always
 * agree on what a token looks like.
 *
 * Known limitations (render literally, like before): nested brackets in link
 * text, and unbalanced parentheses inside a destination that is not wrapped
 * in `<...>`.
 */
export const INLINE_PATTERN_SOURCE =
  "(" +
  [
    "`[^`\\n]+`",
    "\\*\\*[^*\\n]+\\*\\*",
    "__[^_\\n]+__",
    "\\*[^*\\n]+\\*",
    "_[^_\\n]+_",
    "~~[^~\\n]+~~",
    "!\\[[^\\]\\n]*\\]\\(\\s*(?:<[^>\\n]*>|[^)\\n\\s]+)(?:\\s+(?:\"[^\"\\n]*\"|'[^'\\n]*'|\\([^)\\n]*\\)))?\\s*\\)",
    "\\[[^\\]\\n]+\\]\\(\\s*(?:<[^>\\n]*>|[^)\\n\\s]+)(?:\\s+(?:\"[^\"\\n]*\"|'[^'\\n]*'|\\([^)\\n]*\\)))?\\s*\\)",
    "<(?:https?|mailto):[^<>\\n\\s]+>",
    "<[^<>\\n\\s@.]+@[^<>\\n\\s@]+\\.[^<>\\n\\s@]+>",
  ].join("|") +
  ")";

export interface InlineLinkToken {
  kind: "link" | "image";
  /** Link text, or the alt text for images. */
  label: string;
  href: string;
  title: string | null;
}

const LINK_TOKEN =
  /^(!?)\[([^\]\n]*)\]\(\s*(?:<([^>\n]*)>|([^)\n\s]+))(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'|\(([^)\n]*)\)))?\s*\)$/;

/**
 * Parses a complete `[text](dest "title")` or `![alt](src "title")` token,
 * including `<angle bracket>` destinations (which may contain spaces) and the
 * three quoted title forms. Returns null when the token does not match, so
 * callers fall back to rendering the literal text.
 */
export function parseLinkToken(token: string): InlineLinkToken | null {
  const match = LINK_TOKEN.exec(token);
  if (!match) return null;

  const [, marker, label, angleHref, plainHref, dq, sq, parenTitle] = match;
  const href = angleHref ?? plainHref;
  if (href === undefined || href.trim() === "") return null;

  return {
    kind: marker === "!" ? "image" : "link",
    label,
    href: href.trim(),
    title: dq ?? sq ?? parenTitle ?? null,
  };
}

const AUTOLINK =
  /^<(?:(https?|mailto):([^<>\n\s]+)|([^<>\n\s@]+@[^<>\n\s@]+\.[^<>\n\s@]+))>$/;

/**
 * Parses a GFM autolink (`<https://…>`, `<mailto:…>`, or a bare email) and
 * returns the href, or null for anything else (including unsafe schemes such
 * as `<javascript:…>`).
 */
export function parseAutolink(token: string): string | null {
  const match = AUTOLINK.exec(token);
  if (!match) return null;

  if (match[3] !== undefined) return `mailto:${match[3]}`;
  return `${match[1]}:${match[2]}`;
}

function decodeHref(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

function parentDir(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  if (index < 0) return "";
  return path.slice(0, index);
}

/**
 * Resolves a relative link/image target against the folder of `docPath`.
 * Percent-decodes the target and strips any `#fragment`/`?query` suffix.
 * Returns null when the target is not a relative path (has a scheme or is
 * absolute), so callers keep their own handling for those.
 */
export function resolveRelativePath(
  docPath: string,
  target: string,
): string | null {
  const cleaned = decodeHref(target.trim().split(/[?#]/, 1)[0]);
  if (cleaned === "") return null;
  // A scheme (https:, mailto:) or a Windows drive letter (`C:`).
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) return null;
  if (cleaned.startsWith("/") || cleaned.startsWith("\\")) return null;

  const dir = parentDir(docPath);
  const sep = dir.includes("\\") ? "\\" : "/";
  const combined = `${dir.replace(/\\/g, "/")}/${cleaned.replace(/\\/g, "/")}`;
  const absolute = combined.startsWith("/");

  const stack: string[] = [];
  for (const part of combined.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      stack.pop();
      continue;
    }
    stack.push(part);
  }

  if (stack.length === 0) return null;
  return (absolute ? sep : "") + stack.join(sep);
}
