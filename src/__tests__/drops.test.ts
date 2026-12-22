import {
  dropPointCandidates,
  dropZoneForElement,
  isNotAFileError,
  planEditorDrop,
  planExplorerDrop,
  resolveDropZone,
  zoneFromBounds,
} from "../lib/drops";
import type { DropBounds, DropPoint, FileAuthorizer } from "../lib/drops";

/**
 * Fake `authorizeNewFile`: `files` maps raw paths to canonical paths (default
 * identity), folder paths reject with the `not_a_file` error code, and any
 * other rejection is served from `failures`.
 */
function makeAuthorizer(options: {
  files?: Record<string, string>;
  folders?: string[];
  failures?: Record<string, unknown>;
} = {}): FileAuthorizer {
  return async (path: string) => {
    if (options.folders?.includes(path)) {
      throw { code: "not_a_file", message: "Save target is a directory." };
    }
    const failure = options.failures?.[path];
    if (failure !== undefined) throw failure;
    return { path: options.files?.[path] ?? path };
  };
}

function elementMatching(selectors: string[]): {
  closest(selector: string): unknown;
} {
  const matched = new Set(selectors);
  return { closest: (selector: string) => (matched.has(selector) ? {} : null) };
}

describe("isNotAFileError", () => {
  it("matches only the not_a_file error code", () => {
    expect(isNotAFileError({ code: "not_a_file", message: "x" })).toBe(true);
    expect(isNotAFileError({ code: "not_found", message: "x" })).toBe(false);
    expect(isNotAFileError(null)).toBe(false);
    expect(isNotAFileError("not_a_file")).toBe(false);
    expect(isNotAFileError(new Error("boom"))).toBe(false);
  });
});

describe("dropZoneForElement", () => {
  it("routes sidebar and editor ancestors", () => {
    expect(dropZoneForElement(elementMatching([".sidebar"]))).toBe("sidebar");
    expect(dropZoneForElement(elementMatching([".editor"]))).toBe("editor");
  });

  it("returns null for unmatched elements and misses", () => {
    expect(dropZoneForElement(elementMatching([]))).toBeNull();
    expect(dropZoneForElement(null)).toBeNull();
  });

  it("prefers the explorer when both panels match", () => {
    expect(
      dropZoneForElement(elementMatching([".sidebar", ".editor"])),
    ).toBe("sidebar");
  });
});

const TEST_BOUNDS: DropBounds = {
  sidebarLeft: 0,
  sidebarRight: 360,
  editorLeft: 368,
  editorRight: 1200,
  bodyTop: 40,
  bodyBottom: 780,
};

describe("zoneFromBounds", () => {
  it("picks the panel by x inside the body band", () => {
    expect(zoneFromBounds({ x: 100, y: 400 }, TEST_BOUNDS)).toBe("sidebar");
    expect(zoneFromBounds({ x: 700, y: 400 }, TEST_BOUNDS)).toBe("editor");
  });

  it("leaves the resize-handle gap unrouted", () => {
    expect(zoneFromBounds({ x: 364, y: 400 }, TEST_BOUNDS)).toBeNull();
  });

  it("tolerates positions slightly outside the vertical band", () => {
    expect(zoneFromBounds({ x: 100, y: TEST_BOUNDS.bodyTop - 30 }, TEST_BOUNDS)).toBe(
      "sidebar",
    );
    expect(zoneFromBounds({ x: 100, y: TEST_BOUNDS.bodyTop - 100 }, TEST_BOUNDS)).toBeNull();
    expect(zoneFromBounds({ x: 700, y: -460 }, TEST_BOUNDS)).toBeNull();
  });

  it("collapses to an editor-only window when the sidebar is hidden", () => {
    const collapsed: DropBounds = {
      ...TEST_BOUNDS,
      sidebarLeft: 0,
      sidebarRight: 0,
      editorLeft: 0,
    };
    expect(zoneFromBounds({ x: 0, y: 400 }, collapsed)).toBe("sidebar");
    expect(zoneFromBounds({ x: 4, y: 400 }, collapsed)).toBe("editor");
  });
});

describe("dropPointCandidates", () => {
  it("uses the raw position when there is no display scaling", () => {
    expect(dropPointCandidates({ x: 10, y: 20 }, 1)).toEqual([{ x: 10, y: 20 }]);
    expect(dropPointCandidates({ x: 10, y: 20 }, 0.9)).toEqual([{ x: 10, y: 20 }]);
  });

  it("tries the raw position first, then the divided one", () => {
    expect(dropPointCandidates({ x: 100, y: 200 }, 2)).toEqual([
      { x: 100, y: 200 },
      { x: 50, y: 100 },
    ]);
  });
});

describe("resolveDropZone", () => {
  const hitByCssPoint =
    (viewport = { width: 1200, height: 800 }) =>
    (point: DropPoint) => {
      if (
        point.x < 0 ||
        point.y < 0 ||
        point.x > viewport.width ||
        point.y > viewport.height
      ) {
        return null;
      }
      return elementMatching(point.x <= 360 ? [".sidebar"] : [".editor"]);
    };

  it("trusts the raw position when it already is in CSS pixels (macOS)", () => {
    // On Retina displays the divided candidate would misroute this drop to
    // the sidebar (350 <= 360); raw-first keeps it on the editor.
    const zone = resolveDropZone(
      dropPointCandidates({ x: 700, y: 400 }, 2),
      hitByCssPoint(),
      TEST_BOUNDS,
    );
    expect(zone).toBe("editor");
  });

  it("falls back to the divided position for physical payloads", () => {
    const zone = resolveDropZone(
      dropPointCandidates({ x: 1400, y: 900 }, 2),
      hitByCssPoint(),
      TEST_BOUNDS,
    );
    expect(zone).toBe("editor");
  });

  it("routes by bounds when every hit misses the viewport", () => {
    const noHits = () => null;
    expect(
      resolveDropZone([{ x: 1300, y: 850 }, { x: 650, y: 425 }], noHits, TEST_BOUNDS),
    ).toBe("editor");
    expect(
      resolveDropZone([{ x: 200, y: -460 }, { x: 100, y: -230 }], noHits, TEST_BOUNDS),
    ).toBeNull();
  });

  it("respects a real element hit outside the panels (dialogs, chrome)", () => {
    // The raw point lands on the menu bar: an element exists but belongs to
    // no panel, so the drop is ignored even though bounds would match.
    const hitsChrome = (point: DropPoint) =>
      point.y < TEST_BOUNDS.bodyTop ? elementMatching([]) : elementMatching([".editor"]);
    expect(
      resolveDropZone([{ x: 600, y: 20 }, { x: 300, y: 10 }], hitsChrome, TEST_BOUNDS),
    ).toBeNull();
  });

  it("ignores an empty candidate list", () => {
    expect(resolveDropZone([], () => null, TEST_BOUNDS)).toBeNull();
  });
});

describe("planExplorerDrop", () => {
  it("adds canonical file roots and queues them for opening", async () => {
    const plan = await planExplorerDrop(
      ["/raw/a.md"],
      [],
      makeAuthorizer({ files: { "/raw/a.md": "/canon/a.md" } }),
    );

    expect(plan.roots).toEqual([{ path: "/canon/a.md", type: "file" }]);
    expect(plan.filesToOpen).toEqual(["/canon/a.md"]);
    expect(plan.duplicates).toEqual([]);
    expect(plan.errors).toEqual([]);
  });

  it("adds folders through the not_a_file probe without opening them", async () => {
    const plan = await planExplorerDrop(
      ["/tmp/notes"],
      [],
      makeAuthorizer({ folders: ["/tmp/notes"] }),
    );

    expect(plan.roots).toEqual([{ path: "/tmp/notes", type: "folder" }]);
    expect(plan.filesToOpen).toEqual([]);
  });

  it("keeps drop order for mixed batches", async () => {
    const plan = await planExplorerDrop(
      ["/x/a.md", "/x/docs", "/x/b.md"],
      [],
      makeAuthorizer({ folders: ["/x/docs"] }),
    );

    expect(plan.roots).toEqual([
      { path: "/x/a.md", type: "file" },
      { path: "/x/docs", type: "folder" },
      { path: "/x/b.md", type: "file" },
    ]);
    expect(plan.filesToOpen).toEqual(["/x/a.md", "/x/b.md"]);
  });

  it("dedupes against existing roots by canonical path", async () => {
    const plan = await planExplorerDrop(
      ["/raw/a.md", "/raw/docs"],
      ["/canon/a.md", "/raw/docs"],
      makeAuthorizer({
        files: { "/raw/a.md": "/canon/a.md" },
        folders: ["/raw/docs"],
      }),
    );

    expect(plan.roots).toEqual([]);
    expect(plan.duplicates).toEqual(["/raw/a.md", "/raw/docs"]);
  });

  it("dedupes the same batch twice", async () => {
    const plan = await planExplorerDrop(
      ["/x/a.md", "/x/a.md"],
      [],
      makeAuthorizer(),
    );

    expect(plan.roots).toEqual([{ path: "/x/a.md", type: "file" }]);
    expect(plan.duplicates).toEqual(["/x/a.md"]);
  });

  it("collects unrelated errors and continues with the rest", async () => {
    const failure = { code: "permission_denied", message: "nope" };
    const plan = await planExplorerDrop(
      ["/locked", "/ok.md"],
      [],
      makeAuthorizer({ failures: { "/locked": failure } }),
    );

    expect(plan.errors).toEqual([failure]);
    expect(plan.roots).toEqual([{ path: "/ok.md", type: "file" }]);
  });
});

describe("planEditorDrop", () => {
  it("resolves files to canonical paths for loading", async () => {
    const plan = await planEditorDrop(
      ["/raw/b.md"],
      makeAuthorizer({ files: { "/raw/b.md": "/canon/b.md" } }),
    );

    expect(plan.filesToOpen).toEqual(["/canon/b.md"]);
    expect(plan.errors).toEqual([]);
  });

  it("silently ignores folders", async () => {
    const plan = await planEditorDrop(
      ["/some/dir"],
      makeAuthorizer({ folders: ["/some/dir"] }),
    );

    expect(plan.filesToOpen).toEqual([]);
    expect(plan.errors).toEqual([]);
  });

  it("collects real failures", async () => {
    const failure = { code: "not_found", message: "gone" };
    const plan = await planEditorDrop(
      ["/gone.md", "/fine.md"],
      makeAuthorizer({ failures: { "/gone.md": failure } }),
    );

    expect(plan.filesToOpen).toEqual(["/fine.md"]);
    expect(plan.errors).toEqual([failure]);
  });

  it("handles an empty drop", async () => {
    const plan = await planEditorDrop([], makeAuthorizer());

    expect(plan).toEqual({ filesToOpen: [], errors: [] });
  });
});
