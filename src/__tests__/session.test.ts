import {
  documentToSnapshot,
  parseSessionSnapshot,
  SESSION_VERSION,
  type SessionSnapshot,
} from "../lib/session";
import type { OpenDocument } from "../types";

function baseDocument(overrides: Partial<OpenDocument> = {}): OpenDocument {
  return {
    id: "doc-1",
    path: "/workspace/notes.md",
    name: "notes.md",
    kind: "markdown",
    language: "markdown",
    image: null,
    content: "hello",
    savedContent: "hello",
    size: 5,
    modifiedMs: 1,
    ...overrides,
  };
}

function baseSnapshot(): SessionSnapshot {
  return {
    version: SESSION_VERSION,
    activeDocumentId: "doc-1",
    project: {
      name: "Demo",
      projectPath: null,
      projectFilePath: null,
      projectFileModifiedMs: null,
      dirty: false,
      roots: [],
    },
    documents: [documentToSnapshot(baseDocument())],
  };
}

describe("documentToSnapshot", () => {
  it("persists pinned tabs", () => {
    expect(documentToSnapshot(baseDocument({ pinned: true })).pinned).toBe(
      true,
    );
  });

  it("omits the flag for unpinned tabs", () => {
    expect("pinned" in documentToSnapshot(baseDocument())).toBe(false);
  });
});

describe("parseSessionSnapshot", () => {
  it("accepts a snapshot with pinned documents", () => {
    const parsed = parseSessionSnapshot(baseSnapshot());
    expect(parsed).not.toBeNull();
    expect(parsed?.documents[0].pinned).toBeUndefined();

    const snapshot = baseSnapshot();
    snapshot.documents[0] = { ...snapshot.documents[0], pinned: true };

    expect(parseSessionSnapshot(snapshot)?.documents[0].pinned).toBe(true);
  });

  it("rejects a non-boolean pinned flag", () => {
    const snapshot = baseSnapshot();
    snapshot.documents[0] = {
      ...snapshot.documents[0],
      pinned: "yes" as unknown as boolean,
    };

    expect(parseSessionSnapshot(snapshot)).toBeNull();
  });
});
