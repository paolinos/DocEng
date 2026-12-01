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
