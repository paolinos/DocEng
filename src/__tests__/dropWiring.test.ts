import { readFileSync } from "fs";
import { join, resolve } from "path";

/**
 * Structural guards for the native drag & drop feature.
 *
 * The routing breaks silently when any of its string-level contracts is
 * edited away during refactors (class renames, unmounting the hook, empty
 * catch blocks hiding setup failures, config flags disabling the webview
 * drag-drop handler). These tests pin those contracts at the source/config
 * level, so a rename fails CI instead of shipping dead drops.
 */

const ROOT = resolve(__dirname, "..", "..");

function read(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

describe("drop wiring stays mounted", () => {
  const app = read("src/App.tsx");

  it("App mounts the file drop hook with the app actions", () => {
    expect(app).toMatch(/useFileDrop\(actions\)/);
    expect(app).toMatch(/import \{ useFileDrop \} from "\.\/hooks\/useFileDrop"/);
  });
});

describe("drop routing class-name contracts", () => {
  const drops = read("src/lib/drops.ts");
  const sidebar = read("src/components/ui/Sidebar.tsx");
  const editor = read("src/components/ui/EditorPane.tsx");
  const hook = read("src/hooks/useFileDrop.ts");

  it("the router queries .sidebar and .editor ancestors", () => {
    expect(drops).toContain('closest(".sidebar")');
    expect(drops).toContain('closest(".editor")');
  });

  it("the sidebar root still carries the sidebar class", () => {
    expect(sidebar).toMatch(/className=\{[^}]*\? "sidebar /);
    expect(sidebar).toMatch(/: "sidebar"\}/);
  });

  it("the editor root still carries the editor class", () => {
    expect(editor).toMatch(/"editor editor--drop-active" : "editor"/);
    expect(editor).toMatch(/className=\{editorClass\}/);
  });

  it("the hook resolves bounds from the same class names", () => {
    expect(hook).toContain('querySelector<HTMLElement>(".sidebar")');
    expect(hook).toContain('querySelector<HTMLElement>(".editor")');
  });
});

describe("drop failure visibility", () => {
  const hook = read("src/hooks/useFileDrop.ts");

  it("still subscribes to the webview drag-drop event", () => {
    expect(hook).toContain("onDragDropEvent");
  });

  it("does not hide subscription failures behind an empty catch", () => {
    expect(hook).not.toMatch(/catch\s*\(\s*\)\s*=>\s*\{\s*\}/);
    expect(hook).toMatch(/console\.error\([^)]*drag & drop unavailable/);
  });

  it("still reports genuinely ignored drops", () => {
    expect(hook).toMatch(/ignored OS drop/);
  });
});

describe("tauri configuration keeps native drops alive", () => {
  const config = JSON.parse(read("src-tauri/tauri.conf.json"));

  it("never disables dragDropEnabled (would silence onDragDropEvent)", () => {
    const windows = config?.app?.windows ?? [];
    for (const window of windows) {
      expect(window.dragDropEnabled).not.toBe(false);
    }
  });

  it("keeps core permissions so event listeners can subscribe", () => {
    const capabilities = JSON.parse(read("src-tauri/capabilities/default.json"));
    expect(capabilities.permissions).toContain("core:default");
  });
});
