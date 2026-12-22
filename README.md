# DocEng

A project-based desktop editor for plain text and Markdown files, built with
**Tauri 2**, **React 19**, **TypeScript**, and **Vite**.

Projects can be saved in a YAML file: a name plus a list of folders and files
to show in the explorer. The left sidebar shows the project tree; the right pane
is the editor.

## Status — projects, file I/O, and Markdown

Phases 0–2 are complete, with a basic Markdown preview from Phase 3:

- [x] Tauri 2 + React + TypeScript + Vite scaffold
- [x] 30 / 70 workspace with a draggable divider and collapsible sidebar
- [x] In-app menu bar: Project, File, View, Help
- [x] Keyboard shortcuts (`Ctrl/Cmd+B`, `Ctrl/Cmd+F`, `Ctrl/Cmd+Shift+F`,
      `Ctrl/Cmd+N`, `Ctrl/Cmd+Alt+N`, `Ctrl/Cmd+O`, `Ctrl/Cmd+S`,
      `Ctrl/Cmd+Shift+S`, `Ctrl/Cmd+W`, `Ctrl/Cmd+Tab`, `Ctrl/Cmd+1/2/3`,
      `Ctrl/Cmd+C/X/V` in the explorer)
- [x] Find text in the active document with match navigation
- [x] Find in Project across every saved file in the workspace
- [x] IDE-style syntax highlighting for Markdown, fenced code blocks, and common
      code languages
- [x] Zustand stores for project, document, UI, and notifications
- [x] Rust filesystem commands with a canonical-path allowlist
- [x] Atomic text-file writes, UTF-8 / binary / size checks, mtime conflicts
- [x] Rust unit tests for the filesystem, path-policy, and session layers
- [x] Native folder/file pickers with project-root authorization
- [x] Lazy explorer tree backed by `list_directory`
- [x] Copy / cut / paste and drag-to-move files and folders inside the explorer,
      with Replace / Keep both / Cancel on name collisions
- [x] Native OS drag & drop: drop files from the file manager onto the explorer
      (add to project + open) or onto the editor (open without adding)
- [x] Multiple documents in a scrollable tab strip
- [x] Open/read text files into the editor with per-tab dirty tracking
- [x] Save with `Ctrl/Cmd+S`, mtime conflict detection, and reload recovery
- [x] Untitled documents (`Ctrl/Cmd+Alt+N`) that use a native save dialog for
      their first save
- [x] Basic Markdown preview (headings, lists, quotes, code, inline styles)
- [x] OpenAPI/Swagger and AsyncAPI YAML preview in the editor, with Swagger UI
      "Try it out" endpoint testing
- [x] Real project YAML save, save as, and reopen
- [x] Optional projects: start with a folder or file and save the project later
- [x] SQLite session restore for the project, open tabs, tab order, active tab,
      and unsaved edits
- [x] Missing saved paths are skipped with a warning instead of aborting

Folders, files, and documents can be opened from a cold start without creating
a project first. Adding a folder or file, or saving a new document, starts an
implicit `Untitled Project` in memory. Save Project and Save Project As stay
disabled until the workspace has at least one folder or file.

The first time the project YAML is saved, an implicit `Untitled Project` takes
its name from the chosen filename (for example, `notes.yaml` becomes `notes`).
Once saved, Save Project overwrites that file and Save Project As writes a new
one. The project file is not added as an explorer root; the app re-authorizes
the exact project file path before each save.

New files are kept in memory under an `Untitled-N.md` name until the first
save. The first save asks for a destination; saving outside the current project
adds that exact file to the workspace so it can still be read and written
later.

## Tabs and session restore

Opening another file adds a tab; reopening a file that is already open activates
its existing tab instead of creating a duplicate. Switching tabs never discards
or prompts about edits. Save (`Ctrl/Cmd+S`) applies to the active tab, and
`Ctrl/Cmd+W` closes it after a per-tab discard prompt when it is dirty.
`Ctrl/Cmd+Tab` and `Ctrl/Cmd+Shift+Tab` cycle tabs. Changing projects or
creating a new one prompts once for all dirty tabs.

Right-clicking a tab opens a menu with **Pin tab**, **Close**, and **Close
others**. Pinned tabs sort to the front of the tab strip; Close others and
Close All Tabs skip pinned tabs and tabs with unsaved changes instead of
discarding them. Pin state is restored with the session.

## Explorer file operations

Click a file or folder to select it, then use `Ctrl/Cmd+C` (copy),
`Ctrl/Cmd+X` (cut), and `Ctrl/Cmd+V` (paste into the selected folder). The same
actions are in the row's right-click menu, and `Esc` clears the clipboard and
selection. The explorer stays active until you click or type inside the editor,
so opening a file (which moves the caret into the editor) does not break the
click-file → `Ctrl/Cmd+C` → click-folder → `Ctrl/Cmd+V` flow. Once you work in
the editor, those keys are text operations again; paste is never intercepted
while typing in any text field.

Files and folders can also be dragged inside the tree: dropping on a folder
(or a file, to use its parent folder) moves the item — hold `Alt`/`Ctrl` while
dropping to copy instead. Copies and moves never leave the authorized project
roots. When the destination already has an item with the same name, a dialog
offers Replace, Keep both (`name copy.md`), or Cancel. Moved files keep their
open tabs attached to the new path.

Files can also be dragged in from the system file manager (native OS drag &
drop): dropping onto the Explorer panel adds them to the project as roots —
files are opened in the editor too, folders expand into the tree, and items
already in the workspace are reported without being re-added — while dropping
onto the editor opens the files without touching the project (folders are
ignored there). Drops on the menu bar, status bar, or an open dialog are
ignored. The panel under the cursor is resolved from the native drop event's
position, so the routing tolerates the coordinate inaccuracies the webview
runtimes report per platform (macOS title-bar offsets, display scaling,
docked DevTools) instead of trusting one exact pixel.

The project (including an unsaved implicit project), open tabs, tab order,
active tab, and unsaved buffers are restored on launch. State is stored in a
SQLite database at `<app data dir>/doceng.db`:

- Linux: `~/.local/share/com.doceng.app/doceng.db` (depending on the desktop environment)
- macOS: `~/Library/Application Support/com.doceng.app/doceng.db`
- Windows: `%APPDATA%\com.doceng.app\doceng.db`

On startup, saved project roots and files are re-authorized. Paths that no
longer exist are skipped and listed in a warning; the rest of the workspace is
still restored. Clean files are reloaded from disk, while dirty files and
untitled documents keep their in-memory contents. If the database cannot be
read, the app starts with an empty session and keeps the unreadable file as
`doceng.db.bak` when possible.

Session content is also written on every tab or project change and about half a
second after the last edit. Closing the window flushes any pending write before
the window is destroyed.

## OpenAPI and AsyncAPI preview

YAML files whose first key is `openapi:` or `asyncapi:` render in the preview:
Swagger UI for OpenAPI documents (with **Try it out** endpoint testing enabled)
and `@asyncapi/react-component` for AsyncAPI documents (a viewer; it offers no
request testing). In the desktop app the Swagger requests run in the Rust
backend through `tauri-plugin-http`, so the webview's CORS restrictions do not
apply — any `http`/`https` origin listed in the document's `servers` is
reachable as-is. Two caveats: cookie-based sessions may not persist between
requests, and in a plain browser (`vite dev` without Tauri) requests fall back
to the browser's `fetch` with CORS enforced again.

## Syntax highlighting

The editor is built on CodeMirror 6. Markdown files are parsed as Markdown,
including highlighted fenced code blocks, and code files are colored by their
language. Parsers from `@codemirror/language-data` are loaded on demand, so
opening a file does not download every supported grammar. YAML files use the
dedicated `@codemirror/lang-yaml` parser.

The dark theme adds line numbers, the active-line marker, bracket matching, and
find-match highlights while keeping the app's existing monospace layout. Text and
Markdown files keep spell checking; code files do not.

## Finding text in the active file

`Ctrl/Cmd+F` opens an inline find bar for the active document. It searches the
in-memory buffer, so unsaved edits are included immediately. `Enter` and
`Shift+Enter` move to the next and previous match, the match counter reports the
current position, and the `Aa` button toggles case-sensitive matching. `Esc`
closes the bar and returns focus to the editor.

All matches are highlighted in the editor, with the active match emphasized in a
stronger color. Highlights are CodeMirror decorations, so they stay aligned while
typing, scrolling, and switching between edit and split views.

The find bar searches only the current tab. It never reads files from disk and
does not involve the Rust filesystem layer.

## Finding text in the project

`Ctrl/Cmd+Shift+F` opens the **Search** tab (or focuses it if it is already
open). Type a query and press `Enter` or click **Search**; Rust walks every
authorized project folder and individual file root and returns the matches in one
payload. Matching is literal and case-insensitive.

Results are grouped by file, with project-relative paths, line numbers, and the
matched text highlighted. Clicking a result opens the file in a normal tab and
selects/scrolls to the match. The Search tab stays open, so you can jump between
results; clicking a file tab deactivates the Search view, and clicking the Search
tab brings the same query and results back. Closing the Search tab clears only
that view.

Search reads saved files from disk. Unsaved editor buffers are not included;
save the file and search again to pick up edits. Binary, invalid UTF-8, and files
over 10 MB are skipped, as are `.git`, `node_modules`, `target`, `dist`, and
`.next` directories. Results stop after 500 matches or 500 files and show a
truncation notice when a limit is reached.

The Search tab is a UI view, not a document: it is not part of dirty tracking,
Save, Close All Tabs, or session restore. It does not survive an app restart.

## Prerequisites

- Node.js 20+
- Rust stable (1.77+; developed with 1.97)
- Linux only: WebKitGTK and GTK development packages

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev \
  libayatana-appindicator3-dev patchelf
```

## Development

```bash
npm install
make run
```

Frontend-only checks:

```bash
make typecheck
npm run build
```

Backend tests:

```bash
cd src-tauri
cargo test
```

Or run both frontend and backend tests:

```bash
make test
```

## Building release bundles

Use the provided Makefile targets. Each platform target must be run on the
matching host operating system:

```bash
make build-mac   # macOS universal binary (x86_64 + arm64)
make build-win   # Windows x64 installer
make build-linux # Debian x64 package
```

## Architecture

```
src/
  components/       Menu bar, sidebar, tab strip, editor shell, status bar, toasts
  hooks/            Global shortcuts, app actions, session restore/persistence
  lib/              Tauri filesystem/session wrappers, project YAML, editor theme, helpers
  stores/           Zustand: project, document tabs, UI, notifications
  types.ts          Project and document types

src-tauri/src/
  error.rs          Serializable AppError returned over IPC
  fs_ops.rs         project-root authorization, list/stat/read/write commands
  path_policy.rs    Canonical root allowlist (project boundary)
  session.rs        SQLite session schema, migrations, load/save commands
  lib.rs            Tauri builder, session DB setup, command registration
```

The Rust layer owns filesystem access. The frontend never talks to the disk
directly. Paths are canonicalized and must be inside one of the roots authorized
by the open project, which also prevents symlinks from escaping the project.
First-time saves call `authorize_new_file`, which authorizes the exact target
path without granting access to the rest of its folder.

The session database is also owned by Rust (`rusqlite`, with bundled SQLite).
Each save replaces the snapshot inside one transaction; `PRAGMA user_version`
tracks schema migrations. The frontend sends only a validated snapshot and does
not access SQLite directly.

## Project file

`Open Project…` (`Ctrl/Cmd+O`) opens a `.yaml` / `.yml` project file.
`Open Folder as Project…` keeps the older folder-only flow and starts a new
project named after the folder. A saved project looks like this:

```yaml
version: 1
name: My Notes
roots:
  - path: /home/me/notes
    type: folder
  - path: /home/me/todo.md
    type: file
```

The frontend writes this small schema directly in `src/lib/projectFile.ts`; it
quotes scalar values as JSON strings, which are valid YAML double-quoted
scalars, so no YAML dependency is required. The parser intentionally rejects
unknown keys and versions rather than silently dropping project data. On open,
each root is canonicalized and authorized again, so a project file can only
reference paths the user is still allowed to access.

## Roadmap

- **Phase 0 — Foundation:** shell, menus, stores, filesystem layer. ✅
- **Phase 1 — Projects:** folder/file pickers, add files/folders, file tree,
  YAML save/save-as/open. ✅
- **Phase 2 — Editing:** multi-tab editing, dirty state, `Ctrl/Cmd+S`,
  conflicts, and SQLite session restore. ✅
- **Phase 3 — Markdown:** basic preview included; full GFM rendering and polish
  remain.
- **Phase 4 — Hardening:** settings, watchers, tests, packaging, session schema
  migrations.
