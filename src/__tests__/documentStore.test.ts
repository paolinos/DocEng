import { useDocumentStore } from "../stores/documentStore";
import { isDocumentDirty, type OpenDocument } from "../types";

function document(
  id: string,
  path: string,
  overrides: Partial<OpenDocument> = {},
): OpenDocument {
  return {
    id,
    path,
    name: path.split(/[\\/]/).pop() ?? path,
    kind: "markdown",
    language: "markdown",
    image: null,
    content: "edited content",
    savedContent: "original content",
    size: 15,
    modifiedMs: 1,
    ...overrides,
  };
}

function cleanDocument(id: string, path: string): OpenDocument {
  return document(id, path, { content: "same", savedContent: "same" });
}

describe("detachDocumentsUnderRoot", () => {
  afterEach(() => {
    useDocumentStore.getState().closeAllDocuments();
  });

  it("detaches documents under a removed folder and preserves their buffers", () => {
    const nested = document("nested", "/workspace/docs/guide.md");
    const outside = document("outside", "/other/readme.md");
    useDocumentStore.getState().restoreDocuments([nested, outside], nested.id);

    useDocumentStore
      .getState()
      .detachDocumentsUnderRoot("/workspace/docs", true, []);

    const docs = useDocumentStore.getState().documents;
    expect(docs[0]).toMatchObject({
      id: "nested",
      path: null,
      name: "guide.md",
      content: "edited content",
      savedContent: "original content",
      detached: true,
    });
    expect(isDocumentDirty(docs[0])).toBe(true);
    expect(docs[1]).toEqual(outside);
  });

  it("keeps a tab attached when an overlapping remaining root still covers it", () => {
    const nested = document("nested", "/workspace/shared/guide.md");
    useDocumentStore.getState().restoreDocuments([nested], nested.id);

    useDocumentStore.getState().detachDocumentsUnderRoot(
      "/workspace",
      true,
      [{ path: "/workspace/shared", type: "folder" }],
    );

    expect(useDocumentStore.getState().documents[0]).toEqual(nested);
  });

  it("detaches a root file unless another remaining root covers that exact path", () => {
    const opened = document("file", "/workspace/readme.md");
    useDocumentStore.getState().restoreDocuments([opened], opened.id);

    useDocumentStore
      .getState()
      .detachDocumentsUnderRoot("/workspace/readme.md", false, []);

    expect(useDocumentStore.getState().documents[0]).toMatchObject({
      path: null,
      detached: true,
    });
  });

  it("keeps a clean detached tab clean so it can close without a discard prompt", () => {
    const clean = cleanDocument("clean", "/workspace/clean.md");
    useDocumentStore.getState().restoreDocuments([clean], clean.id);

    useDocumentStore
      .getState()
      .detachDocumentsUnderRoot("/workspace", true, []);

    expect(isDocumentDirty(useDocumentStore.getState().documents[0])).toBe(false);
  });
});

describe("toggleDocumentPinned", () => {
  afterEach(() => {
    useDocumentStore.getState().closeAllDocuments();
  });

  it("moves the pinned tab to the front, keeping relative order in each group", () => {
    const a = cleanDocument("a", "/w/a.md");
    const b = cleanDocument("b", "/w/b.md");
    const c = cleanDocument("c", "/w/c.md");
    useDocumentStore.getState().restoreDocuments([a, b, c], a.id);

    useDocumentStore.getState().toggleDocumentPinned("c");

    expect(useDocumentStore.getState().documents.map((doc) => doc.id)).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(useDocumentStore.getState().documents[0].pinned).toBe(true);
  });

  it("keeps multiple pinned tabs in pin order and restores order on unpin", () => {
    const a = cleanDocument("a", "/w/a.md");
    const b = cleanDocument("b", "/w/b.md");
    const c = cleanDocument("c", "/w/c.md");
    useDocumentStore.getState().restoreDocuments([a, b, c], a.id);

    useDocumentStore.getState().toggleDocumentPinned("c");
    useDocumentStore.getState().toggleDocumentPinned("b");

    expect(useDocumentStore.getState().documents.map((doc) => doc.id)).toEqual([
      "c",
      "b",
      "a",
    ]);

    useDocumentStore.getState().toggleDocumentPinned("c");

    expect(useDocumentStore.getState().documents.map((doc) => doc.id)).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(useDocumentStore.getState().documents.find((d) => d.id === "c")?.pinned).toBeFalsy();
  });

  it("ignores toggles for unknown ids", () => {
    const a = cleanDocument("a", "/w/a.md");
    useDocumentStore.getState().restoreDocuments([a], a.id);

    useDocumentStore.getState().toggleDocumentPinned("missing");

    expect(useDocumentStore.getState().documents).toEqual([a]);
  });
});

describe("closeDocuments", () => {
  afterEach(() => {
    useDocumentStore.getState().closeAllDocuments();
  });

  it("closes several tabs at once and moves the active id to a surviving tab", () => {
    const a = cleanDocument("a", "/w/a.md");
    const b = cleanDocument("b", "/w/b.md");
    const c = cleanDocument("c", "/w/c.md");
    useDocumentStore.getState().restoreDocuments([a, b, c], b.id);

    useDocumentStore.getState().closeDocuments(["a", "b"]);

    const state = useDocumentStore.getState();
    expect(state.documents.map((doc) => doc.id)).toEqual(["c"]);
    expect(state.activeId).toBe("c");
  });

  it("keeps the active id when the active tab is not part of the batch", () => {
    const a = cleanDocument("a", "/w/a.md");
    const b = cleanDocument("b", "/w/b.md");
    useDocumentStore.getState().restoreDocuments([a, b], a.id);

    useDocumentStore.getState().closeDocuments(["b"]);

    const state = useDocumentStore.getState();
    expect(state.activeId).toBe("a");
    expect(state.documents.map((doc) => doc.id)).toEqual(["a"]);
  });

  it("clears the active id when closing everything", () => {
    const a = cleanDocument("a", "/w/a.md");
    useDocumentStore.getState().restoreDocuments([a], a.id);

    useDocumentStore.getState().closeDocuments(["a"]);

    const state = useDocumentStore.getState();
    expect(state.documents).toHaveLength(0);
    expect(state.activeId).toBeNull();
  });
});

describe("openDocument with pinned tabs", () => {
  afterEach(() => {
    useDocumentStore.getState().closeAllDocuments();
  });

  it("appends new unpinned tabs behind pinned ones", () => {
    const a = cleanDocument("a", "/w/a.md");
    const b = cleanDocument("b", "/w/b.md");
    useDocumentStore.getState().restoreDocuments([a, b], a.id);
    useDocumentStore.getState().toggleDocumentPinned("b");

    const newId = useDocumentStore.getState().openDocument({
      path: "/w/new.md",
      name: "new.md",
      kind: "markdown",
      language: "markdown",
      image: null,
      content: "same",
      savedContent: "same",
      size: 4,
      modifiedMs: 1,
    });

    const ids = useDocumentStore.getState().documents.map((doc) => doc.id);
    expect(ids[0]).toBe("b");
    expect(ids[ids.length - 1]).toBe(newId);
  });
});
