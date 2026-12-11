import { pasteTargetFor } from "../stores/clipboardStore";

describe("pasteTargetFor", () => {
  it("returns a folder's own path", () => {
    expect(
      pasteTargetFor({ path: "/workspace/docs", name: "docs", isDir: true }),
    ).toBe("/workspace/docs");
  });

  it("returns a file's parent directory", () => {
    expect(
      pasteTargetFor({
        path: "/workspace/docs/guide.md",
        name: "guide.md",
        isDir: false,
      }),
    ).toBe("/workspace/docs");
  });

  it("handles Windows separators", () => {
    expect(
      pasteTargetFor({
        path: "C:\\workspace\\notes.md",
        name: "notes.md",
        isDir: false,
      }),
    ).toBe("C:\\workspace");
  });

  it("returns null when there is no containing folder", () => {
    expect(pasteTargetFor(null)).toBeNull();
    expect(
      pasteTargetFor({ path: "/at-root.md", name: "at-root.md", isDir: false }),
    ).toBeNull();
  });
});
