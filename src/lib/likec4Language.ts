import {
  LanguageDescription,
  LanguageSupport,
  StreamLanguage,
} from "@codemirror/language";
import {
  blankLikeC4Line,
  copyLikeC4State,
  likeC4Indent,
  likeC4TokenTable,
  readLikeC4Token,
  startLikeC4State,
} from "./likec4Grammar";
import type { LikeC4State } from "./likec4Grammar";

/**
 * CodeMirror language for the LikeC4 DSL. The tokenizer itself lives in
 * `likec4Grammar.ts`; this file only adapts it to `StreamLanguage` and attaches
 * the editor behaviour the DSL benefits from.
 */
const likeC4Language = StreamLanguage.define<LikeC4State>({
  name: "LikeC4",
  startState: startLikeC4State,
  copyState: copyLikeC4State,
  token: readLikeC4Token,
  blankLine: blankLikeC4Line,
  indent: likeC4Indent,
  // Bracket tokens are emitted under their literal character so that
  // `bracketMatching()` recognizes them; this table gives them a tag.
  tokenTable: likeC4TokenTable,
  languageData: {
    commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
    closeBrackets: { brackets: ["(", "[", "{", "'", '"', "`"] },
    indentOnInput: /^\s*[}\]]/,
    // LikeC4 identifiers may contain dashes (`frontend-app`).
    wordChars: "-_",
  },
});

/**
 * Single shared instance, like `yamlSupport`: a `HighlightStyle` scope is
 * matched against the exact `Language` that produced the tree, so the parser
 * installed in the editor and `likec4HighlightStyle` must be the same object.
 */
export const likec4Support = new LanguageSupport(likeC4Language);

/**
 * Lets Markdown fenced blocks (```c4, ```likec4) and file-name lookups reach
 * the same grammar without going through `@codemirror/language-data`, which has
 * no LikeC4 entry.
 */
export const likec4Description = LanguageDescription.of({
  name: "LikeC4",
  alias: ["likec4", "c4"],
  extensions: ["c4", "likec4"],
  load: async () => likec4Support,
});
