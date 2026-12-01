import { tags } from "@lezer/highlight";
import type { Tag } from "@lezer/highlight";

/**
 * Tokenizer for the LikeC4 DSL (`.c4` / `.likec4`).
 *
 * There is no Lezer grammar for LikeC4, so the language is colorized with a
 * CodeMirror streaming parser. The word lists and literals mirror LikeC4's own
 * grammar (`@likec4/language-server`'s Langium grammar), which keeps the mode
 * honest about what the DSL actually accepts: line comments, block comments,
 * `'…'` / `"…"` strings (which may span lines), `'''…'''` / `"""…"""` Markdown
 * strings, dash-containing identifiers, `#tag` ids, `tech:icon` literals,
 * percentages, hex colors, and the relation arrows.
 *
 * The module is deliberately free of CodeMirror imports: `readLikeC4Token`
 * returns `@lezer/highlight` tag *names* (as documented for
 * `StreamParser.token`), which `likec4Language.ts` hands to `StreamLanguage`.
 * That keeps the tokenizer unit-testable without a DOM.
 */

/** Minimal structural view of `StringStream` used by the tokenizer. */
export interface LikeC4Stream {
  pos: number;
  start: number;
  eol(): boolean;
  peek(): string | undefined;
  next(): string | void;
  eatWhile(match: RegExp | ((ch: string) => boolean)): boolean;
  match(
    pattern: string | RegExp,
    consume?: boolean,
  ): boolean | RegExpMatchArray | null;
  current(): string;
  skipToEnd(): void;
}

/** Quote delimiter a multi-line string was opened with. */
export type LikeC4Quote = "'" | '"' | "'''" | '"""';

export interface LikeC4State {
  /** True while inside an unterminated block comment. */
  blockComment: boolean;
  /** Set while inside an unterminated string. */
  quote: LikeC4Quote | null;
  /** Stack of unclosed `{` / `[` blocks; its size drives indentation. */
  openers: LikeC4Bracket[];
  /** The previous token was a kind keyword: `component ui …` */
  pendingKind: boolean;
  /** The previous token was a property keyword: `shape browser` */
  pendingProperty: boolean;
}

export type LikeC4Bracket = "{" | "[";

export function startLikeC4State(): LikeC4State {
  return {
    blockComment: false,
    quote: null,
    openers: [],
    pendingKind: false,
    pendingProperty: false,
  };
}

export function copyLikeC4State(state: LikeC4State): LikeC4State {
  return { ...state, openers: state.openers.slice() };
}

/** Called for empty lines: context survives, pending slots do not. */
export function blankLikeC4Line(state: LikeC4State): void {
  state.pendingKind = false;
  state.pendingProperty = false;
}

/**
 * Indentation column for a line that starts in `state`. A line beginning with
 * a closing brace dedents itself out of its block.
 */
export function likeC4Indent(
  state: LikeC4State,
  textAfter: string,
  context: { unit: number },
): number {
  const closing = /^[}\]]/.test(textAfter) && state.openers.length > 0;
  const depth = state.openers.length - (closing ? 1 : 0);

  return Math.max(0, depth) * context.unit;
}

/** Sections and top-level blocks. */
const SECTION_KEYWORDS = new Set([
  "add",
  "diff",
  "extend",
  "extends",
  "from",
  "global",
  "globals",
  "import",
  "likec4lib",
  "model",
  "remove",
  "specification",
  "views",
]);

/** View predicates and dynamic-view flow control. */
const CONTROL_KEYWORDS = new Set([
  "alt",
  "and",
  "break",
  "catch",
  "dynamic",
  "else",
  "exclude",
  "finally",
  "if",
  "include",
  "includeAncestors",
  "is",
  "loop",
  "not",
  "of",
  "opt",
  "or",
  "par",
  "parallel",
  "sequence",
  "step",
  "try",
  "when",
  "where",
  "with",
]);

/**
 * Words that name a type: they are colored as types and make the *next*
 * identifier a definition (`component ui …`). Besides LikeC4's own keywords
 * this covers the conventional built-in kinds, which the grammar resolves as
 * plain identifiers (`saas = system 'Our SaaS'`).
 */
const DECLARATION_KEYWORDS = new Set([
  "actor",
  "agent",
  "bucket",
  "cloud",
  "component",
  "compute",
  "container",
  "custom",
  "database",
  "deploy",
  "deploymentNode",
  "document",
  "dynamicPredicateGroup",
  "element",
  "endpoint",
  "folder",
  "group",
  "instance",
  "instanceOf",
  "kind",
  "node",
  "person",
  "predicate",
  "predicateGroup",
  "queue",
  "region",
  "relationship",
  "server",
  "service",
  "softwareSystem",
  "storage",
  "style",
  "styleGroup",
  "system",
  "tag",
  "theme",
  "view",
]);

/** Property keys, whose value is colored like a literal. */
const PROPERTY_KEYWORDS = new Set([
  "apply",
  "arrow",
  "autoLayout",
  "background",
  "border",
  "color",
  "description",
  "descriptionFile",
  "icon",
  "iconColor",
  "iconPosition",
  "iconSize",
  "icons",
  "layout",
  "legend",
  "line",
  "link",
  "links",
  "metadata",
  "multiple",
  "navigateTo",
  "notes",
  "notation",
  "opacity",
  "order",
  "padding",
  "rank",
  "routing",
  "shape",
  "size",
  "sizing",
  "summary",
  "tags",
  "technology",
  "textSize",
  "title",
  "use",
  "variant",
  "variants",
]);

/** Grammar keywords that contain a dot. */
const DOTTED_KEYWORDS = new Set(["element.kind", "element.tag"]);

/**
 * Bracket tokens are returned by their literal character so the tree contains
 * single-character node names, which is what CodeMirror's `bracketMatching`
 * looks for. The table supplies the tag for those names.
 */
export const likeC4TokenTable: { [name: string]: Tag } = {
  "{": tags.brace,
  "}": tags.brace,
  "[": tags.squareBracket,
  "]": tags.squareBracket,
  "(": tags.paren,
  ")": tags.paren,
};

const BRACKETS: { [char: string]: string } = {
  "{": "{",
  "}": "}",
  "[": "[",
  "]": "]",
  "(": "(",
  ")": ")",
};

const SEPARATORS = new Set([",", ";"]);

/** Longest first: `]-<->` must win over `]`, which must win over `-`. */
const OPERATORS = [
  "]-<->",
  "]-[",
  "]->",
  "]-",
  "<->",
  "<--",
  "<-",
  "->",
  "-->",
  "--",
  "==",
  "!=",
  "=",
  "!",
  "~>",
  "<~>",
  "<~",
  "~",
];

const HEX_COLOR = /#[0-9a-fA-F]{3,8}\b/;
const HASH_ID = /#[\w-]+/;
const LIB_ICON = /(?:aws|azure|bootstrap|gcp|md|tech):[-\w]+/;
const URI_WITH_SCHEMA = /\w+:\/{2}\S+/;
const NUMBER = /\d+(?:\.\d+)?%?/;
const IDENT_START = /[A-Za-z_]/;
const IDENT_REST = /[-\w]/;
const IDENT_TAIL = /\.[A-Za-z_*][-\w*]*/;
const WILDCARD = /\.(?:\*|_)/;

export function readLikeC4Token(
  stream: LikeC4Stream,
  state: LikeC4State,
): string | null {
  if (stream.eol()) {
    return null;
  }

  if (state.quote !== null) {
    return readStringBody(stream, state, state.quote);
  }

  if (state.blockComment) {
    return readBlockCommentBody(stream, state);
  }

  if (stream.eatWhile(/[ \t]/)) {
    return null;
  }

  if (stream.match("//")) {
    stream.skipToEnd();
    clearPending(state);

    return "lineComment";
  }

  if (stream.match("/*")) {
    state.blockComment = true;
    clearPending(state);

    return readBlockCommentBody(stream, state);
  }

  const quote = openingQuote(stream);
  if (quote !== null) {
    state.quote = quote;
    clearPending(state);

    return readStringBody(stream, state, quote);
  }

  if (stream.match(URI_WITH_SCHEMA)) {
    clearPending(state);

    return "url";
  }

  if (stream.match(LIB_ICON)) {
    clearPending(state);

    return "namespace";
  }

  if (stream.match(HEX_COLOR)) {
    clearPending(state);

    return "color";
  }

  if (stream.match(NUMBER)) {
    clearPending(state);

    return "number";
  }

  for (const operator of OPERATORS) {
    if (stream.match(operator)) {
      clearPending(state);

      return "operator";
    }
  }

  const head = stream.peek();

  if (head !== undefined && BRACKETS[head] !== undefined) {
    stream.next();

    if (head === "{" || head === "[") {
      state.openers.push(head);
    } else if (
      (head === "}" && state.openers[state.openers.length - 1] === "{") ||
      (head === "]" && state.openers[state.openers.length - 1] === "[")
    ) {
      state.openers.pop();
    }

    clearPending(state);

    return BRACKETS[head];
  }

  if (stream.match(HASH_ID)) {
    clearPending(state);

    return "labelName";
  }

  if (stream.match(WILDCARD) || stream.match("*")) {
    clearPending(state);

    return "atom";
  }

  if (head !== undefined && SEPARATORS.has(head)) {
    stream.next();

    return "separator";
  }

  if (head !== undefined && IDENT_START.test(head)) {
    return readIdentifier(stream, state);
  }

  stream.next();

  // Generic punctuation (`:`, `.`, `@`) may sit between a keyword and its
  // value, so it must not consume the pending slot.
  return "punctuation";
}

function readIdentifier(stream: LikeC4Stream, state: LikeC4State): string {
  stream.next();
  stream.eatWhile(IDENT_REST);

  let dotted = false;
  while (stream.match(IDENT_TAIL)) {
    dotted = true;
  }

  const word = stream.current();

  // `._*` / `.name` chains are references, never keywords.
  if (dotted && !DOTTED_KEYWORDS.has(word)) {
    clearPending(state);

    return "propertyName";
  }

  const kind = state.pendingKind;
  const value = state.pendingProperty;
  clearPending(state);

  if (word === "true" || word === "false") {
    return "bool";
  }

  // Reserved words are never element names, so they win over the pending slot.
  if (SECTION_KEYWORDS.has(word) || DOTTED_KEYWORDS.has(word)) {
    return "keyword";
  }

  if (CONTROL_KEYWORDS.has(word)) {
    return "controlKeyword";
  }

  // A name in declaration position wins over the kind list: `element container`
  // declares a kind called `container`, it is not a type itself.
  if (kind) {
    return "variableName.definition";
  }

  if (DECLARATION_KEYWORDS.has(word)) {
    state.pendingKind = true;

    return "typeName";
  }

  if (PROPERTY_KEYWORDS.has(word)) {
    state.pendingProperty = true;

    return "attributeName";
  }

  if (value) {
    return "attributeValue";
  }

  // `customer = actor 'Customer'` — the identifier before `=` is a definition.
  if (stream.match(/[ \t]*=(?!=)/, false) !== null) {
    return "variableName.definition";
  }

  return "variableName";
}

/**
 * Consumes a string opener (`'''`, `"""`, `'` or `"`) and returns its
 * delimiter. Leaves the stream untouched when there is no string here.
 */
function openingQuote(stream: LikeC4Stream): LikeC4Quote | null {
  const head = stream.peek();

  if (head !== "'" && head !== '"') {
    return null;
  }

  const marker = head + head + head;
  if (stream.match(marker) !== null) {
    return marker as LikeC4Quote;
  }

  stream.next();

  return head as LikeC4Quote;
}

function readStringBody(
  stream: LikeC4Stream,
  state: LikeC4State,
  quote: LikeC4Quote,
): string {
  const name = quote.length === 3 ? "docString" : "string";

  while (!stream.eol()) {
    if (stream.peek() === "\\") {
      stream.next();
      stream.next();
      continue;
    }

    if (stream.match(quote)) {
      state.quote = null;

      return name;
    }

    stream.next();
  }

  // LikeC4 strings may span lines; the delimiter survives in the state.
  return name;
}

function readBlockCommentBody(
  stream: LikeC4Stream,
  state: LikeC4State,
): string {
  while (!stream.eol()) {
    if (stream.match("*/")) {
      state.blockComment = false;

      return "blockComment";
    }

    stream.next();
  }

  return "blockComment";
}

function clearPending(state: LikeC4State): void {
  state.pendingKind = false;
  state.pendingProperty = false;
}
