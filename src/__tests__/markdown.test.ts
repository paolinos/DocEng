import {
  cellAlignments,
  INLINE_PATTERN_SOURCE,
  isDelimiterRow,
  parseAutolink,
  parseLinkToken,
  parseTableBlock,
  resolveRelativePath,
  splitRow,
} from "../lib/markdown";

function toLines(source: string): string[] {
  return source.replace(/\r\n?/g, "\n").split("\n");
}

const GFM_SAMPLE = [
  "| Tables   |      Are      |  Cool |",
  "|----------|:-------------:|------:|",
  "| col 1 is |  left-aligned | $1600 |",
  "| col 2 is |    centered   |   $12 |",
  "| col 3 is | right-aligned |    $1 |",
].join("\n");

describe("splitRow", () => {
  it("splits on pipes and trims cells", () => {
    expect(splitRow("| Tables   |      Are      |  Cool |")).toEqual([
      "Tables",
      "Are",
      "Cool",
    ]);
    expect(splitRow("a | b")).toEqual(["a", "b"]);
  });

  it("keeps escaped pipes inside cells", () => {
    expect(splitRow("| a \\| b | c |")).toEqual(["a | b", "c"]);
  });
});

describe("isDelimiterRow", () => {
  it("accepts pipe delimiter rows with alignment markers", () => {
    expect(isDelimiterRow("|----------|:-------------:|------:|")).toBe(true);
    expect(isDelimiterRow("|---|---|")).toBe(true);
    expect(isDelimiterRow("- | -")).toBe(true);
  });

  it("rejects rows that are not delimiters", () => {
    // Plain thematic breaks keep their meaning.
    expect(isDelimiterRow("---")).toBe(false);
    expect(isDelimiterRow("| col 1 |")).toBe(false);
    expect(isDelimiterRow("|:-x:|")).toBe(false);
    expect(isDelimiterRow("")).toBe(false);
  });
});

describe("cellAlignments", () => {
  it("maps colons to alignments", () => {
    expect(cellAlignments("|---|:--:|--:|:--|")).toEqual([
      null,
      "center",
      "right",
      "left",
    ]);
  });
});

describe("parseTableBlock", () => {
  it("parses the canonical GFM example", () => {
    const table = parseTableBlock(toLines(GFM_SAMPLE), 0);

    expect(table).not.toBeNull();
    expect(table!.header).toEqual(["Tables", "Are", "Cool"]);
    expect(table!.alignments).toEqual([null, "center", "right"]);
    expect(table!.rows).toEqual([
      ["col 1 is", "left-aligned", "$1600"],
      ["col 2 is", "centered", "$12"],
      ["col 3 is", "right-aligned", "$1"],
    ]);
    expect(table!.nextIndex).toBe(5);
  });

  it("parses a single-column table", () => {
    const table = parseTableBlock(["| a |", "| - |", "| b |"], 0);

    expect(table).not.toBeNull();
    expect(table!.header).toEqual(["a"]);
    expect(table!.rows).toEqual([["b"]]);
  });

  it("normalizes ragged rows to the header width", () => {
    const table = parseTableBlock(
      ["| a | b | c |", "| - | - | - |", "| short |", "| 1 | 2 | 3 | 4 |"],
      0,
    );

    expect(table!.rows).toEqual([["short", "", ""], ["1", "2", "3"]]);
  });

  it("stops at blank or pipe-free lines", () => {
    const table = parseTableBlock(
      [
        "| a | b |",
        "| - | - |",
        "| 1 | 2 |",
        "",
        "| not consumed |",
      ],
      0,
    );

    expect(table!.rows).toEqual([["1", "2"]]);
    expect(table!.nextIndex).toBe(3);
  });

  it("rejects non-tables", () => {
    expect(parseTableBlock(["no pipes here", "|---|"], 0)).toBeNull();
    expect(parseTableBlock(["| a | b |", "plain text"], 0)).toBeNull();
    expect(parseTableBlock(["| a |", "|---|---|"], 0)).toBeNull();
    expect(parseTableBlock(["| a | b |"], 0)).toBeNull();
    expect(parseTableBlock(["---"], 0)).toBeNull();
  });
});

function firstToken(text: string): string | null {
  const match = new RegExp(INLINE_PATTERN_SOURCE, "g").exec(text);
  return match ? match[0] : null;
}

function allTokens(text: string): string[] {
  const pattern = new RegExp(INLINE_PATTERN_SOURCE, "g");
  const tokens: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) tokens.push(match[0]);
  return tokens;
}

describe("parseLinkToken", () => {
  it("parses links with double-quoted titles", () => {
    expect(parseLinkToken('[Link](https://example.com "Tooltip")')).toEqual({
      kind: "link",
      label: "Link",
      href: "https://example.com",
      title: "Tooltip",
    });
  });

  it("accepts single-quoted and parenthesized titles", () => {
    expect(parseLinkToken("[a](https://x.tld 'One')")?.title).toBe("One");
    expect(parseLinkToken("[a](https://x.tld (Two))")?.title).toBe("Two");
    expect(parseLinkToken("[a](https://x.tld)")?.title).toBeNull();
  });

  it("parses images, including empty alt text", () => {
    expect(parseLinkToken("![Alt text](image.png)")).toEqual({
      kind: "image",
      label: "Alt text",
      href: "image.png",
      title: null,
    });
    expect(parseLinkToken("![](img/a.png)")?.label).toBe("");
  });

  it("supports angle-bracket destinations with spaces", () => {
    const token = parseLinkToken('![logo](<assets/my logo.png> "T")');
    expect(token).toEqual({
      kind: "image",
      label: "logo",
      href: "assets/my logo.png",
      title: "T",
    });
  });

  it("rejects malformed tokens so callers render them literally", () => {
    expect(parseLinkToken("[a]()")).toBeNull();
    expect(parseLinkToken("[a]( )")).toBeNull();
    expect(parseLinkToken("[not a link")).toBeNull();
    expect(parseLinkToken("a](b)")).toBeNull();
  });
});

describe("parseAutolink", () => {
  it("parses URL, mailto, and bare-email autolinks", () => {
    expect(parseAutolink("<https://autolink.example.com>")).toBe(
      "https://autolink.example.com",
    );
    expect(parseAutolink("<http://a.b/c?d=e>")).toBe("http://a.b/c?d=e");
    expect(parseAutolink("<mailto:hi@example.com>")).toBe("mailto:hi@example.com");
    expect(parseAutolink("<user@example.com>")).toBe("mailto:user@example.com");
  });

  it("rejects unsafe or malformed targets", () => {
    expect(parseAutolink("<javascript:alert(1)>")).toBeNull();
    expect(parseAutolink("<div>")).toBeNull();
    expect(parseAutolink("<a b>")).toBeNull();
    expect(parseAutolink("bare")).toBeNull();
  });
});

describe("resolveRelativePath", () => {
  const doc = "/workspace/docs/guide.md";

  it("resolves against the document folder", () => {
    expect(resolveRelativePath(doc, "image.png")).toBe(
      "/workspace/docs/image.png",
    );
    expect(resolveRelativePath(doc, "./img/x.png")).toBe(
      "/workspace/docs/img/x.png",
    );
    expect(resolveRelativePath(doc, "../shared/logo.png")).toBe(
      "/workspace/shared/logo.png",
    );
  });

  it("percent-decodes and strips fragments/queries", () => {
    expect(resolveRelativePath(doc, "docs%20files/a b.png")).toBe(
      "/workspace/docs/docs files/a b.png",
    );
    expect(resolveRelativePath(doc, "sub/page.md#section")).toBe(
      "/workspace/docs/sub/page.md",
    );
    expect(resolveRelativePath(doc, "image.png?v=2")).toBe(
      "/workspace/docs/image.png",
    );
  });

  it("returns null for targets it must not touch", () => {
    expect(resolveRelativePath(doc, "https://cdn.example.com/a.png")).toBeNull();
    expect(resolveRelativePath(doc, "mailto:a@b.c")).toBeNull();
    expect(resolveRelativePath(doc, "/abs/x.png")).toBeNull();
    expect(resolveRelativePath(doc, "#section")).toBeNull();
    expect(resolveRelativePath(doc, "  ")).toBeNull();
  });

  it("handles Windows paths", () => {
    expect(
      resolveRelativePath("C:\\project\\docs\\a.md", "..\\img\\x.png"),
    ).toBe("C:\\project\\img\\x.png");
  });
});

describe("INLINE_PATTERN_SOURCE", () => {
  it("keeps link/image/title tokens whole so the parsers can run", () => {
    expect(firstToken('see [Link](https://example.com "Tooltip") now')).toBe(
      '[Link](https://example.com "Tooltip")',
    );
    expect(firstToken("pic ![Alt text](image.png) end")).toBe(
      "![Alt text](image.png)",
    );
    expect(firstToken("mail <https://autolink.example.com> ok")).toBe(
      "<https://autolink.example.com>",
    );
  });

  it("matches the same tokens the parsers accept", () => {
    const token = firstToken('![a b](<c d.png> "T")');
    expect(token).not.toBeNull();
    expect(parseLinkToken(token!)).not.toBeNull();
  });

  it("does not let emphasis inside destinations split a token", () => {
    expect(allTokens("mix **b** ![a_1](img/x_1.png \"t\") _i_ done")).toEqual([
      "**b**",
      "![a_1](img/x_1.png \"t\")",
      "_i_",
    ]);
  });
});
