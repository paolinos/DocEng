import {
  dropZoneForElement,
  isNotAFileError,
  planEditorDrop,
  planExplorerDrop,
} from "../lib/drops";
import type { FileAuthorizer } from "../lib/drops";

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
