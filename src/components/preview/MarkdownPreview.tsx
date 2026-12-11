import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  INLINE_PATTERN_SOURCE,
  parseAutolink,
  parseLinkToken,
  parseTableBlock,
  resolveRelativePath,
} from "../../lib/markdown";
import type { TableAlignment } from "../../lib/markdown";
import { fileSystem } from "../../lib/fs";
import { C4Diagram } from "../diagram/C4Diagram";
import { MermaidDiagram } from "../diagram/MermaidDiagram";

interface MarkdownPreviewProps {
  source: string;
  /** Absolute path of the document, used to resolve relative images/links. */
  path?: string | null;
  /** Opens a relative document link (resolved path) in the editor. */
  onOpenFile?: (path: string) => void;
}

interface InlineContext {
  docPath: string | null;
  onOpenFile?: (path: string) => void;
}

const REMOTE_IMAGE_SRC = /^(?:https?:|data:image\/)/i;

const SAFE_HREF = /^(https?:|mailto:|#|\/)/i;

function safeHref(href: string): string | null {
  const trimmed = href.trim();
  if (SAFE_HREF.test(trimmed)) return trimmed;
  return null;
}

interface MarkdownImageProps {
  src: string;
  alt: string;
  title: string | null;
  docPath: string | null;
}

/**
 * Renders `![alt](src)`: remote URLs pass straight through, relative sources
 * are resolved against the document folder and loaded from disk as data URLs
 * (same pipeline as image tabs). Missing or unreachable files degrade to an
 * alt-text placeholder instead of a broken image.
 */
function MarkdownImage({ src, alt, title, docPath }: MarkdownImageProps) {
  const trimmed = src.trim();
  const isRemote = REMOTE_IMAGE_SRC.test(trimmed);
  const filePath =
    isRemote || docPath === null ? null : resolveRelativePath(docPath, trimmed);

  const [dataUrl, setDataUrl] = useState<string | null>(
    isRemote ? trimmed : null,
  );
  const [status, setStatus] = useState<"loading" | "ready" | "failed">(
    isRemote ? "ready" : filePath === null ? "failed" : "loading",
  );

  useEffect(() => {
    let cancelled = false;

    if (isRemote) {
      setDataUrl(trimmed);
      setStatus("ready");
      return;
    }

    if (filePath === null) {
      // Unsaved document, or an absolute/foreign target we cannot load.
      setDataUrl(null);
      setStatus("failed");
      return;
    }

    setDataUrl(null);
    setStatus("loading");
    fileSystem
      .readImageFile(filePath)
      .then((image) => {
        if (cancelled) return;
        setDataUrl(image.dataUrl);
        setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("failed");
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, docPath]);

  if (status === "loading") {
    return (
      <span className="markdown-preview__img--loading">
        {alt || "Loading image…"}
      </span>
    );
  }

  if (status === "failed" || dataUrl === null) {
    return (
      <span
        className="markdown-preview__img--missing"
        title={filePath ?? src}
      >
        {alt || src}
      </span>
    );
  }

  return (
    <img
      className="markdown-preview__img"
      src={dataUrl}
      alt={alt}
      title={title ?? undefined}
      onError={() => setStatus("failed")}
    />
  );
}

function renderInline(
  text: string,
  keyPrefix: string,
  ctx: InlineContext,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = new RegExp(INLINE_PATTERN_SOURCE, "g");
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-${match.index}`;

    if (token.startsWith("`")) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**") || token.startsWith("__")) {
      nodes.push(
        <strong key={key}>{renderInline(token.slice(2, -2), key, ctx)}</strong>,
      );
    } else if (token.startsWith("~~")) {
      nodes.push(<del key={key}>{token.slice(2, -2)}</del>);
    } else if (token.startsWith("<")) {
      const href = parseAutolink(token);
      nodes.push(
        href ? (
          <a key={key} href={href} target="_blank" rel="noreferrer">
            {token.slice(1, -1)}
          </a>
        ) : (
          <span key={key}>{token}</span>
        ),
      );
    } else if (token.startsWith("*") || token.startsWith("_")) {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), key, ctx)}</em>);
    } else {
      const tokenLink = parseLinkToken(token);
      if (tokenLink === null) {
        nodes.push(token);
      } else if (tokenLink.kind === "image") {
        nodes.push(
          <MarkdownImage
            key={key}
            src={tokenLink.href}
            alt={tokenLink.label}
            title={tokenLink.title}
            docPath={ctx.docPath}
          />,
        );
      } else {
        nodes.push(renderLinkToken(tokenLink, key, ctx));
      }
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function renderLinkToken(
  token: { label: string; href: string; title: string | null },
  key: string,
  ctx: InlineContext,
): ReactNode {
  const href = safeHref(token.href);
  if (href !== null) {
    return (
      <a key={key} href={href} title={token.title ?? undefined} target="_blank" rel="noreferrer">
        {renderInline(token.label, key, ctx)}
      </a>
    );
  }

  const resolved =
    ctx.docPath === null ? null : resolveRelativePath(ctx.docPath, token.href);

  if (resolved !== null && ctx.onOpenFile) {
    return (
      <button
        type="button"
        key={key}
        className="markdown-preview__file-link"
        title={resolved}
        onClick={() => ctx.onOpenFile?.(resolved)}
      >
        {renderInline(token.label, key, ctx)}
      </button>
    );
  }

  return <span key={key}>{renderInline(token.label, key, ctx)}</span>;
}

interface ListGroup {
  ordered: boolean;
  items: string[];
}

function alignmentClass(alignment: TableAlignment | null): string | undefined {
  return alignment ? `markdown-preview__cell--${alignment}` : undefined;
}

function renderBlocks(source: string, ctx: InlineContext): ReactNode[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let list: ListGroup | null = null;
  let quote: string[] = [];
  let index = 0;

  function flushParagraph() {
    if (paragraph.length === 0) return;
    const text = paragraph.join(" ");
    blocks.push(
      <p key={`p-${blocks.length}`}>
        {renderInline(text, `p-${blocks.length}`, ctx)}
      </p>,
    );
    paragraph = [];
  }

  function flushList() {
    if (!list) return;
    const items = list.items.map((item, itemIndex) => (
      <li key={`li-${itemIndex}`}>
        {renderInline(item, `li-${blocks.length}-${itemIndex}`, ctx)}
      </li>
    ));

    blocks.push(
      list.ordered ? (
        <ol key={`list-${blocks.length}`}>{items}</ol>
      ) : (
        <ul key={`list-${blocks.length}`}>{items}</ul>
      ),
    );
    list = null;
  }

  function flushQuote() {
    if (quote.length === 0) return;
    blocks.push(
      <blockquote key={`quote-${blocks.length}`}>
        {renderInline(quote.join(" "), `quote-${blocks.length}`, ctx)}
      </blockquote>,
    );
    quote = [];
  }

  function flushAll() {
    flushParagraph();
    flushList();
    flushQuote();
  }

  while (index < lines.length) {
    const line = lines[index];

    const fence = /^\s*```(\w*)\s*$/.exec(line);
    if (fence) {
      flushAll();
      const language = fence[1].toLowerCase();
      const code: string[] = [];
      index += 1;

      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }

      if (language === "mermaid") {
        blocks.push(
          <MermaidDiagram
            key={`mermaid-${blocks.length}`}
            source={code.join("\n")}
          />,
        );
      } else if (language === "likec4" || language === "c4") {
        blocks.push(
          <C4Diagram
            key={`c4-${blocks.length}`}
            source={code.join("\n")}
            compact
          />,
        );
      } else {
        blocks.push(
          <pre key={`code-${blocks.length}`} className="markdown-preview__code">
            <code className={language ? `language-${language}` : undefined}>
              {code.join("\n")}
            </code>
          </pre>,
        );
      }
      index += 1;
      continue;
    }

    if (/^\s*$/.test(line)) {
      flushAll();
      index += 1;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushAll();
      const level = heading[1].length;
      const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      blocks.push(
        <Tag key={`h-${blocks.length}`}>
          {renderInline(heading[2].trim(), `h-${blocks.length}`, ctx)}
        </Tag>,
      );
      index += 1;
      continue;
    }

    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flushAll();
      blocks.push(<hr key={`hr-${blocks.length}`} />);
      index += 1;
      continue;
    }

    const quoteLine = /^\s*>\s?(.*)$/.exec(line);
    if (quoteLine) {
      flushParagraph();
      flushList();
      quote.push(quoteLine[1]);
      index += 1;
      continue;
    }

    const unordered = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (unordered || ordered) {
      flushParagraph();
      flushQuote();
      const isOrdered = ordered !== null;
      const item = (ordered ?? unordered)?.[1] ?? "";

      if (list && list.ordered !== isOrdered) {
        flushList();
      }

      list ??= { ordered: isOrdered, items: [] };
      list.items.push(item);
      index += 1;
      continue;
    }

    const table = parseTableBlock(lines, index);
    if (table) {
      flushAll();
      const key = `table-${blocks.length}`;
      blocks.push(
        <div className="markdown-preview__table" key={key}>
          <table>
            <thead>
              <tr>
                {table.header.map((cell, cellIndex) => (
                  <th
                    className={alignmentClass(table.alignments[cellIndex])}
                    key={`th-${cellIndex}`}
                  >
                    {renderInline(cell, `${key}-th-${cellIndex}`, ctx)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr key={`tr-${rowIndex}`}>
                  {row.map((cell, cellIndex) => (
                    <td
                      className={alignmentClass(table.alignments[cellIndex])}
                      key={`td-${cellIndex}`}
                    >
                      {renderInline(cell, `${key}-td-${rowIndex}-${cellIndex}`, ctx)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      index = table.nextIndex;
      continue;
    }

    flushList();
    flushQuote();
    paragraph.push(line.trim());
    index += 1;
  }

  flushAll();
  return blocks;
}

export function MarkdownPreview({
  source,
  path = null,
  onOpenFile,
}: MarkdownPreviewProps) {
  const ctx: InlineContext = { docPath: path, onOpenFile };
  return (
    <article className="markdown-preview">{renderBlocks(source, ctx)}</article>
  );
}
