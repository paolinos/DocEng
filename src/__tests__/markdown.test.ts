import {
  cellAlignments,
  isDelimiterRow,
  parseTableBlock,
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
