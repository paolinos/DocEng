import { markdown } from "@codemirror/lang-markdown";
import {
  LanguageDescription,
  StringStream,
  language,
  matchBrackets,
} from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { highlightTree } from "@lezer/highlight";
import {
  docEngHighlightStyle,
  likec4HighlightStyle,
} from "../lib/editorTheme";
import {
  blankLikeC4Line,
  likeC4Indent,
  readLikeC4Token,
  startLikeC4State,
} from "../lib/likec4Grammar";
import type { LikeC4State } from "../lib/likec4Grammar";
import {
  likec4Description,
  likec4Support,
} from "../lib/likec4Language";

/**
 * Runs the tokenizer over a single line and returns `[text, tag]` pairs.
 * `StringStream` is the same object CodeMirror hands to a stream parser, and
 * `readLikeC4Token` is called the way the parser calls it: `start` is reset
 * before every token, and null tokens (whitespace) are dropped.
 */
function tokenizeLine(
  line: string,
  state: LikeC4State,
): [string, string][] {
  const stream = new StringStream(line, 4, 2);
  const tokens: [string, string][] = [];

  while (!stream.eol()) {
    stream.start = stream.pos;
    const token = readLikeC4Token(stream, state);
    const text = stream.current();

    if (stream.pos === stream.start) {
      throw new Error(`Tokenizer stalled at ${JSON.stringify(text)}`);
    }

    if (token !== null && text !== "") {
      tokens.push([text, token]);
    }
  }

  return tokens;
}

/** Tokenizes multi-line source, carrying state across lines like the parser. */
function tokenize(source: string, state = startLikeC4State()): [string, string][] {
  const tokens: [string, string][] = [];

  for (const line of source.split("\n")) {
    if (line === "") {
      blankLikeC4Line(state);
      continue;
    }

    tokens.push(...tokenizeLine(line, state));
  }

  return tokens;
}

function tagsOf(source: string, state?: LikeC4State): string[] {
  return tokenize(source, state).map(([, tag]) => tag);
}

describe("LikeC4 stream tokenizer", () => {
  it("colors section keywords and braces", () => {
    expect(tokenize("specification {")).toEqual([
      ["specification", "keyword"],
      ["{", "{"],
    ]);
  });

  it("treats declared element kinds as definitions", () => {
    expect(tokenize("element actor")).toEqual([
      ["element", "typeName"],
      ["actor", "variableName.definition"],
    ]);
  });

  it("colors builtin kinds and the name they declare", () => {
    expect(tokenize("component ui 'Frontend' {")).toEqual([
      ["component", "typeName"],
      ["ui", "variableName.definition"],
      ["'Frontend'", "string"],
      ["{", "{"],
    ]);
  });

  it("marks the identifier assigned to as a definition", () => {
    expect(tagsOf("saas = system 'Our SaaS'")).toEqual([
      "variableName.definition",
      "operator",
      "typeName",
      "string",
    ]);
  });

  it("keeps references distinct from definitions", () => {
    expect(tagsOf("customer -> saas 'enjoys our product'")).toEqual([
      "variableName",
      "operator",
      "variableName",
      "string",
    ]);
  });

  it("matches multi-character relation arrows before their parts", () => {
    expect(tagsOf("a <-> b <- c ]-> d")).toEqual([
      "variableName",
      "operator",
      "variableName",
      "operator",
      "variableName",
      "operator",
      "variableName",
    ]);
  });

  it("colors property keys and their literal values", () => {
    expect(tokenize("shape browser")).toEqual([
      ["shape", "attributeName"],
      ["browser", "attributeValue"],
    ]);
    expect(tokenize("color: muted;")).toEqual([
      ["color", "attributeName"],
      [":", "punctuation"],
      ["muted", "attributeValue"],
      [";", "separator"],
    ]);
  });

  it("colors hex colors, icons and tag ids", () => {
    expect(tokenize("icon tech:nextjs")).toEqual([
      ["icon", "attributeName"],
      ["tech:nextjs", "namespace"],
    ]);
    expect(tokenize("color #ff0099")).toEqual([
      ["color", "attributeName"],
      ["#ff0099", "color"],
    ]);
    expect(tokenize("customer#vip")).toEqual([
      ["customer", "variableName"],
      ["#vip", "labelName"],
    ]);
  });

  it("colors numbers, percentages and booleans", () => {
    expect(tokenize("opacity 0.5 size 200 padding 5% fixed true")).toEqual([
      ["opacity", "attributeName"],
      ["0.5", "number"],
      ["size", "attributeName"],
      ["200", "number"],
      ["padding", "attributeName"],
      ["5%", "number"],
      ["fixed", "variableName"],
      ["true", "bool"],
    ]);
  });

  it("colors view predicates and wildcards", () => {
    expect(tokenize("include *")).toEqual([
      ["include", "controlKeyword"],
      ["*", "atom"],
    ]);
    expect(tokenize("exclude node.home.*")).toEqual([
      ["exclude", "controlKeyword"],
      ["node.home.*", "propertyName"],
    ]);
  });

  it("keeps dotted references in one token", () => {
    expect(tokenize("node.home {")).toEqual([
      ["node.home", "propertyName"],
      ["{", "{"],
    ]);
  });

  it("treats dotted grammar keywords as keywords", () => {
    expect(tokenize("element.kind 'Payment'")).toEqual([
      ["element.kind", "keyword"],
      ["'Payment'", "string"],
    ]);
  });

  it("ignores comment text and colors the whole line", () => {
    expect(tokenize("// UI fetches data from the Backend")).toEqual([
      ["// UI fetches data from the Backend", "lineComment"],
    ]);
  });

  it("carries block comments across lines", () => {
    const state = startLikeC4State();
    const tokens = tokenize("/* style\n muted\n*/ color", state);

    expect(tokens.slice(0, 3)).toEqual([
      ["/* style", "blockComment"],
      [" muted", "blockComment"],
      ["*/", "blockComment"],
    ]);
    expect(tokens[3]).toEqual(["color", "attributeName"]);
    expect(state.blockComment).toBe(false);
  });

  it("supports the multi-line strings the DSL allows", () => {
    const state = startLikeC4State();
    const tokens = tokenize(
      [
        "description '",
        "  Implements business logic",
        "  and exposes as REST API",
        "'",
      ].join("\n"),
      state,
    );

    expect(tokens).toEqual([
      ["description", "attributeName"],
      ["'", "string"],
      ["  Implements business logic", "string"],
      ["  and exposes as REST API", "string"],
      ["'", "string"],
    ]);
    expect(state.quote).toBeNull();
  });

  it("colors triple-quoted markdown strings as doc strings", () => {
    expect(tagsOf("description '''\nbold **text**\n'''")).toEqual([
      "attributeName",
      "docString",
      "docString",
      "docString",
    ]);
  });

  it("ends an unterminated string at the closing quote only", () => {
    const state = startLikeC4State();
    tokenize("description 'unclosed", state);
    expect(state.quote).toBe("'");

    tokenize("still inside", state);
    expect(state.quote).toBe("'");

    tokenize("now closed' title 'X'", state);
    expect(state.quote).toBeNull();
  });

  it("does not let strings or comments leak into later lines", () => {
    const tags = tagsOf(
      [
        "description 'a /* not a comment */ b'",
        "title 'Landscape view'",
      ].join("\n"),
    );

    expect(tags).toEqual(["attributeName", "string", "attributeName", "string"]);
  });

  it("keeps identifiers with dashes together", () => {
    expect(tokenize("frontend-app = component 'Web'")).toEqual([
      ["frontend-app", "variableName.definition"],
      ["=", "operator"],
      ["component", "typeName"],
      ["'Web'", "string"],
    ]);
  });

  it("keeps reserved words as keywords in declaration position", () => {
    expect(tokenize("view of saas {")).toEqual([
      ["view", "typeName"],
      ["of", "controlKeyword"],
      ["saas", "variableName"],
      ["{", "{"],
    ]);
  });

  it("tracks brace nesting for indentation", () => {
    const state = startLikeC4State();
    tokenize("model { saas = system 'S' { component ui 'UI' {", state);
    expect(state.openers).toEqual(["{", "{", "{"]);
    expect(likeC4Indent(state, "title 'X'", { unit: 2 })).toBe(6);
    expect(likeC4Indent(state, "}", { unit: 2 })).toBe(4);

    tokenize("} }", state);
    expect(state.openers).toEqual(["{"]);
  });

  it("dedents after a bracket closes on an otherwise empty stack", () => {
    const state = startLikeC4State();
    expect(likeC4Indent(state, "}", { unit: 2 })).toBe(0);
  });

  it("tokenizes the whole sample document without leaving state behind", () => {
    const state = startLikeC4State();
    const tokens = tokenize(SAMPLE, state);
    const names = tokens.map(([, tag]) => tag);

    expect(state).toEqual({
      blockComment: false,
      quote: null,
      openers: [],
      pendingKind: false,
      pendingProperty: false,
    });
    expect(names).not.toContain("invalid");
    expect(names.filter((name) => name === "keyword").length).toBeGreaterThanOrEqual(
      3,
    );
    expect(names.filter((name) => name === "string").length).toBeGreaterThanOrEqual(
      6,
    );
    expect(names.filter((name) => name === "operator").length).toBe(4);
    expect(tokens
      .filter(([text]) => text.includes("Nextjs"))
      .map(([text]) => text)).toEqual(["'Nextjs application, hosted on Vercel'"]);
  });
});

describe("LikeC4 CodeMirror language", () => {
  /** Leaf nodes of a real parse, as `[text, node name]` pairs. */
  function nodes(source: string): [string, string][] {
    const found: [string, string][] = [];

    likec4Support.language.parser.parse(source).cursor().iterate((cursor) => {
      if (cursor.name === "Document" || cursor.from === cursor.to) return;
      found.push([source.slice(cursor.from, cursor.to), cursor.name]);
    });

    return found;
  }

  it("exposes named bracket nodes so bracket matching works", () => {
    expect(nodes("model { }").map(([, name]) => name)).toEqual([
      "keyword",
      "{",
      "}",
    ]);
  });

  it("tags tokens with the highlight tags the theme styles", () => {
    expect(nodes("include *").map(([, name]) => name)).toEqual([
      "controlKeyword",
      "atom",
    ]);
  });

  it("merges nothing that changes color", () => {
    expect(nodes("title 'Landscape view'")).toEqual([
      ["title", "attributeName"],
      ["'Landscape view'", "string"],
    ]);
  });

  it("keeps dotted tags such as definitions", () => {
    expect(nodes("saas = system 'Our SaaS'")).toEqual([
      ["saas", "variableName.definition"],
      ["=", "operator"],
      ["system", "typeName"],
      ["'Our SaaS'", "string"],
    ]);
  });

  it("registers as the state language and matches brackets", () => {
    const state = EditorState.create({
      doc: "model { }",
      extensions: [likec4Support],
    });

    expect(state.facet(language)).toBe(likec4Support.language);
    expect(matchBrackets(state, 6, 1)?.end?.from).toBe(8);
  });
});

describe("LikeC4 language description", () => {
  it("is reachable from .c4 / .likec4 file names and fence info strings", () => {
    const descriptions = [likec4Description];

    expect(LanguageDescription.matchFilename(descriptions, "system.likec4")).toBe(
      likec4Description,
    );
    expect(LanguageDescription.matchFilename(descriptions, "map.c4")).toBe(
      likec4Description,
    );
    expect(
      LanguageDescription.matchLanguageName(descriptions, "c4", true),
    ).toBe(likec4Description);
    expect(
      LanguageDescription.matchLanguageName(descriptions, "LikeC4", true),
    ).toBe(likec4Description);
  });

  it("loads eagerly and mounts inside Markdown code fences", async () => {
    // Awaiting first keeps `support` set, so the Markdown parser mounts the
    // sub-language during its synchronous parse.
    await likec4Description.load();

    const state = EditorState.create({
      doc: "```c4\ninclude *\n```\n",
      extensions: [markdown({ codeLanguages: [likec4Description] })],
    });

    // The region is the fenced body, between the ``` lines.
    expect(likec4Support.language.findRegions(state)).toEqual([
      { from: 6, to: 15 },
    ]);
  });
});

/**
 * End-to-end check of the coloring pipeline: tokens from the stream parser,
 * tags from the token table, classes from the app's highlight styles. This is
 * what decides whether a `.c4` file actually looks like code in the editor.
 */
describe("LikeC4 theme classes", () => {
  function spans(source: string): [string, string][] {
    const found: [string, string][] = [];

    highlightTree(
      likec4Support.language.parser.parse(source),
      [docEngHighlightStyle, likec4HighlightStyle],
      (from, to, style) => {
        found.push([source.slice(from, to), style]);
      },
    );

    return found.filter(([text]) => text.trim() !== "");
  }

  it("assigns a style class to every colored token", () => {
    const styled = spans(SAMPLE);

    expect(styled.length).toBeGreaterThan(40);
    expect(styled.every(([, style]) => style !== "")).toBe(true);
    // Bracket tokens get the operator/punctuation color through the table.
    expect(styled.find(([text]) => text === "{")?.[1]).toBeTruthy();
  });

  it("reaches hex colors through the scoped style", () => {
    // `tags.color` is absent from the shared style, so a class here can only
    // come from `likec4HighlightStyle`.
    const [, style] = spans("color #ff0099")[1];

    expect(style).toBeTruthy();
  });
});

const SAMPLE = `specification {
  element actor
  element system
  element component
}

model {
  customer = actor 'Customer' {
    description 'The regular customer of the system'
  }

  saas = system 'Our SaaS' {
    component ui 'Frontend' {
      description 'Nextjs application, hosted on Vercel'
      style {
        icon tech:nextjs
        shape browser
      }
    }
    component backend 'Backend Services' {
      description '
        Implements business logic
        and exposes as REST API
      '
    }

    // UI fetches data from the Backend
    ui -> backend 'fetches via HTTPS'
  }

  // Customer uses the UI
  customer -> saas 'enjoys our product'
}

views {

  view index {
    title 'Landscape view'

    include *
  }

  view of saas {
    include *

    style customer {
      color muted
    }
  }

}`;
