import { useEffect, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  ChevronRight,
  ClipboardPaste,
  Copy,
  File,
  FileCode2,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Network,
  Scissors,
  X,
} from "lucide-react";
import { dirname } from "@tauri-apps/api/path";
import type { PathInfo } from "../../lib/fs";
import { errorMessage, fileSystem } from "../../lib/fs";
import { basename } from "../../lib/utils";
import {
  pasteTargetFor,
  useClipboardStore,
} from "../../stores/clipboardStore";
import type { TreeSelection } from "../../stores/clipboardStore";
import { useDocumentStore, selectActivePath } from "../../stores/documentStore";
import { useProjectStore } from "../../stores/projectStore";
import { useToastStore } from "../../stores/toastStore";
import type { DocumentKind, OpenDocument, ProjectRoot } from "../../types";
import { documentKindForPath, isDocumentDirty } from "../../types";

function iconForKind(kind: DocumentKind) {
  switch (kind) {
    case "markdown":
      return FileText;
    case "code":
      return FileCode2;
    case "image":
      return ImageIcon;
    case "likec4":
      return Network;
    default:
      return File;
  }
}

function iconClassForKind(kind: DocumentKind): string {
  switch (kind) {
    case "markdown":
      return "markdown";
    case "code":
      return "code";
    case "image":
      return "image";
    case "likec4":
      return "likec4";
    default:
      return "file";
  }
}

interface TreeEntry {
  path: string;
  name: string;
  isDir: boolean;
}

interface FileTreeProps {
  roots: ProjectRoot[];
  onOpenFile: (path: string) => void;
  onRemoveRoot: (rootId: string) => void;
  onRenamePath: (path: string, newName: string, isFolder: boolean) => Promise<void>;
  onTrashPath: (path: string, isFolder: boolean) => Promise<void>;
  onCreateFile: (parentPath: string, name: string) => Promise<void>;
  onCreateFolder: (parentPath: string, name: string) => Promise<void>;
  onExportC4: (path: string) => Promise<void>;
  onCopyPath: (entry: TreeSelection) => void;
  onCutPath: (entry: TreeSelection) => void;
  onPasteInto: (targetDir: string) => Promise<void>;
  onMoveEntry: (
    entry: TreeSelection,
    targetDir: string,
    asCopy: boolean,
  ) => Promise<void>;
}

interface ActiveDrag {
  entry: TreeEntry;
  x: number;
  y: number;
  copy: boolean;
  targetDir: string | null;
}

interface RemoveConfirmation {
  root: ProjectRoot;
  dirtyDocuments: OpenDocument[];
  detachedCount: number;
}

interface TreeInteraction {
  selectedPath: string | null;
  cutPath: string | null;
  dropTargetDir: string | null;
  justDragged: () => boolean;
  onSelect: (entry: TreeEntry) => void;
  onRowPointerDown: (
    event: ReactPointerEvent<HTMLButtonElement>,
    entry: TreeEntry,
  ) => void;
  onRowKeyDown: (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    entry: TreeEntry,
  ) => void;
}

interface TreeNodeProps {
  entry: TreeEntry;
  depth: number;
  revision: number;
  defaultExpanded?: boolean;
  rootId?: string;
  onOpenFile: (path: string) => void;
  onRequestRemove?: (root: ProjectRoot) => void;
  onContextMenu: (event: MouseEvent<HTMLButtonElement>, entry: TreeEntry, root?: ProjectRoot) => void;
  interaction: TreeInteraction;
}

function TreeNode({
  entry,
  depth,
  revision,
  defaultExpanded = false,
  rootId,
  onOpenFile,
  onRequestRemove,
  onContextMenu,
  interaction,
}: TreeNodeProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [entries, setEntries] = useState<PathInfo[] | null>(null);
  const [loadedRevision, setLoadedRevision] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const push = useToastStore((state) => state.push);
  const activePath = useDocumentStore(selectActivePath);
  const root = useProjectStore((state) =>
    rootId ? state.project.roots.find((item) => item.id === rootId) : undefined,
  );

  useEffect(() => {
    if (!entry.isDir || !expanded) return;
    if (loadedRevision === revision) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    fileSystem
      .listDirectory(entry.path)
      .then((listing) => {
        if (cancelled) return;
        setEntries(listing);
        setLoadedRevision(revision);
      })
      .catch((cause) => {
        if (cancelled) return;
        setError(errorMessage(cause));
        setLoadedRevision(revision);
        push(
          `Could not open folder "${entry.name}": ${errorMessage(cause)}`,
          "error",
          7000,
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    entry.isDir,
    entry.path,
    entry.name,
    expanded,
    revision,
    loadedRevision,
    push,
  ]);

  const isActive = !entry.isDir && activePath === entry.path;
  const dropDir = pasteTargetFor(entry);

  const rowClasses = ["tree__row"];
  if (isActive) rowClasses.push("tree__row--active");
  if (interaction.selectedPath === entry.path) {
    rowClasses.push("tree__row--selected");
  }
  if (interaction.cutPath === entry.path) rowClasses.push("tree__row--cut");
  if (dropDir !== null && dropDir === interaction.dropTargetDir) {
    rowClasses.push("tree__row--drop-target");
  }

  const kind = entry.isDir ? null : documentKindForPath(entry.path);
  const Icon = entry.isDir
    ? expanded
      ? FolderOpen
      : Folder
    : iconForKind(kind ?? "unsupported");

  function activate() {
    if (entry.isDir) {
      setExpanded((value) => !value);
    } else {
      onOpenFile(entry.path);
    }
  }

  return (
    <li
      className="tree__node"
      role="treeitem"
      aria-expanded={entry.isDir ? expanded : undefined}
      aria-selected={isActive}
    >
      <div className="tree__row-container">
        <button
          type="button"
          className={rowClasses.join(" ")}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          title={entry.path}
          data-path={entry.path}
          data-is-dir={entry.isDir}
          data-drop-dir={dropDir ?? undefined}
          onClick={() => {
            if (interaction.justDragged()) return;
            interaction.onSelect(entry);
            activate();
          }}
          onPointerDown={(event) => interaction.onRowPointerDown(event, entry)}
          onKeyDown={(event) => interaction.onRowKeyDown(event, entry)}
          onContextMenu={(event) => onContextMenu(event, entry, root)}
        >
          <span className="tree__chevron" aria-hidden="true">
            {entry.isDir ? (
              <ChevronRight
                size={12}
                className={expanded ? "tree__chevron-icon--open" : undefined}
              />
            ) : null}
          </span>
          <Icon
            size={14}
            className={
              entry.isDir
                ? "tree__icon tree__icon--folder"
                : `tree__icon tree__icon--${iconClassForKind(kind ?? "unsupported")}`
            }
          />
          <span className="tree__label">{entry.name}</span>
        </button>
        {rootId ? (
          <button
            type="button"
            className="tree__remove"
            title={`Remove ${entry.name} ${root?.type === "folder" ? "folder" : "file"} from project (keeps it on disk)`}
            aria-label={`Remove ${entry.name} ${root?.type === "folder" ? "folder" : "file"} from project`}
            onClick={() => root && onRequestRemove?.(root)}
          >
            <X size={13} />
          </button>
        ) : null}
      </div>

      {entry.isDir && expanded ? (
        <ul className="tree__list" role="group">
          {loading ? (
            <li className="tree__note" style={{ paddingLeft: `${26 + depth * 14}px` }}>
              Loading…
            </li>
          ) : null}

          {!loading && error ? (
            <li
              className="tree__note tree__note--error"
              style={{ paddingLeft: `${26 + depth * 14}px` }}
              title={error}
            >
              Could not read folder
            </li>
          ) : null}

          {!loading && !error && entries?.length === 0 ? (
            <li
              className="tree__note"
              style={{ paddingLeft: `${26 + depth * 14}px` }}
            >
              Empty folder
            </li>
          ) : null}

          {entries?.map((child) => (
            <TreeNode
              key={child.path}
              entry={child}
              depth={depth + 1}
              revision={revision}
              onOpenFile={onOpenFile}
              onRequestRemove={onRequestRemove}
              onContextMenu={onContextMenu}
              interaction={interaction}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function FileTree({
  roots,
  onOpenFile,
  onRemoveRoot,
  onRenamePath,
  onTrashPath,
  onCreateFile,
  onCreateFolder,
  onExportC4,
  onCopyPath,
  onCutPath,
  onPasteInto,
  onMoveEntry,
}: FileTreeProps) {
  const revision = useProjectStore((state) => state.explorerRevision);
  const [confirmation, setConfirmation] = useState<RemoveConfirmation | null>(null);
  const [menu, setMenu] = useState<{ entry: TreeEntry; root?: ProjectRoot; x: number; y: number } | null>(null);
  const [renameTarget, setRenameTarget] = useState<TreeEntry | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<TreeEntry | null>(null);
  const [createTarget, setCreateTarget] = useState<{
    entry: TreeEntry;
    type: "file" | "folder";
  } | null>(null);
  const [createValue, setCreateValue] = useState("");
  const documents = useDocumentStore((state) => state.documents);
  const clipboard = useClipboardStore((state) => state.clipboard);
  const selection = useClipboardStore((state) => state.selection);
  const setSelection = useClipboardStore((state) => state.setSelection);
  const resetClipboardStore = useClipboardStore((state) => state.reset);

  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const dragRef = useRef<{
    entry: TreeEntry;
    originX: number;
    originY: number;
    active: boolean;
  } | null>(null);
  const dragJustEndedRef = useRef(false);
  // The removal half of the listeners added by the current drag, kept as a
  // ref so cleanup always detaches the exact functions that were attached,
  // even after re-renders created newer copies of them.
  const dragDetachRef = useRef<(() => void) | null>(null);

  useEffect(() => () => dragDetachRef.current?.(), []);

  function dropTargetAt(clientX: number, clientY: number): string | null {
    const element = document.elementFromPoint(clientX, clientY);
    const row =
      element instanceof Element
        ? element.closest<HTMLElement>(".tree__row[data-drop-dir]")
        : null;
    return row?.dataset.dropDir ?? null;
  }

  function onWindowPointerMove(event: PointerEvent) {
    const pending = dragRef.current;
    if (!pending) return;

    if (!pending.active) {
      const distance = Math.hypot(
        event.clientX - pending.originX,
        event.clientY - pending.originY,
      );
      if (distance < 5) return;
      pending.active = true;
    }

    setDrag({
      entry: pending.entry,
      x: event.clientX,
      y: event.clientY,
      copy: event.altKey || event.ctrlKey,
      targetDir: dropTargetAt(event.clientX, event.clientY),
    });
  }

  function cleanupPointerDrag() {
    dragDetachRef.current?.();
    dragDetachRef.current = null;
  }

  function onPointerCancel() {
    dragRef.current = null;
    cleanupPointerDrag();
    setDrag(null);
  }

  function onWindowPointerUp(event: PointerEvent) {
    const pending = dragRef.current;
    dragRef.current = null;
    cleanupPointerDrag();
    setDrag(null);

    if (!pending?.active) return;

    // The browser still delivers a click on the source row after the drag;
    // swallow it so the file does not reopen.
    dragJustEndedRef.current = true;
    window.setTimeout(() => {
      dragJustEndedRef.current = false;
    }, 0);

    const target = dropTargetAt(event.clientX, event.clientY);
    if (target === null) return;
    void onMoveEntry(pending.entry, target, event.altKey || event.ctrlKey);
  }

  const interaction: TreeInteraction = {
    selectedPath: selection?.path ?? null,
    cutPath: clipboard?.mode === "cut" ? clipboard.path : null,
    dropTargetDir: drag?.targetDir ?? null,
    justDragged: () => dragJustEndedRef.current,
    onSelect: (entry) => {
      if (dragJustEndedRef.current) return;
      setSelection(entry);
    },
    onRowPointerDown: (event, entry) => {
      if (event.button !== 0) return;
      // A second press while a drag is pending must not stack a second set
      // of window listeners; detach the previous one first.
      cleanupPointerDrag();
      dragRef.current = {
        entry,
        originX: event.clientX,
        originY: event.clientY,
        active: false,
      };
      const move = onWindowPointerMove;
      const up = onWindowPointerUp;
      const cancel = onPointerCancel;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      dragDetachRef.current = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
      };
      // Keep receiving pointer events while the cursor leaves the window, so
      // fast or outward drags cannot strand the drag in an active state.
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Capture is best-effort; the window listeners still cover releases
        // inside the viewport.
      }
    },
    onRowKeyDown: (event, entry) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        resetClipboardStore();
        return;
      }
      if (!(event.metaKey || event.ctrlKey)) return;

      const key = event.key.toLowerCase();
      if (key === "c") {
        event.preventDefault();
        event.stopPropagation();
        onCopyPath(entry);
      } else if (key === "x") {
        event.preventDefault();
        event.stopPropagation();
        onCutPath(entry);
      } else if (key === "v") {
        const target = pasteTargetFor(entry);
        if (clipboard && target !== null) {
          event.preventDefault();
          event.stopPropagation();
          void onPasteInto(target);
        }
      }
    },
  };

  const isWithinRoot = (path: string, rootPath: string) =>
    path.startsWith(`${rootPath}/`) || path.startsWith(`${rootPath}\\`);

  function requestRemove(root: ProjectRoot) {
    const affected = documents.filter(
      (document) =>
        document.path !== null &&
        (document.path === root.path ||
          (root.type === "folder" && isWithinRoot(document.path, root.path))),
    );
    const remainingRoots = roots.filter((item) => item.id !== root.id);
    const detachedCount = affected.filter((document) => {
      const path = document.path;
      return (
        path !== null &&
        !remainingRoots.some(
          (remainingRoot) =>
            path === remainingRoot.path ||
            (remainingRoot.type === "folder" &&
              isWithinRoot(path, remainingRoot.path)),
        )
      );
    }).length;

    setConfirmation({
      root,
      dirtyDocuments: affected.filter(isDocumentDirty),
      detachedCount,
    });
  }

  function confirmRemove() {
    if (!confirmation) return;
    const rootId = confirmation.root.id;
    setConfirmation(null);
    onRemoveRoot(rootId);
  }

  function openContextMenu(
    event: MouseEvent<HTMLButtonElement>,
    entry: TreeEntry,
    root?: ProjectRoot,
  ) {
    event.preventDefault();
    setMenu({ entry, root, x: event.clientX, y: event.clientY });
  }

  async function confirmRename() {
    if (!renameTarget) return;
    const entry = renameTarget;
    setRenameTarget(null);
    await onRenamePath(entry.path, renameValue, entry.isDir);
  }

  async function confirmTrash() {
    if (!deleteTarget) return;
    const entry = deleteTarget;
    setDeleteTarget(null);
    await onTrashPath(entry.path, entry.isDir);
  }

  async function confirmCreate() {
    if (!createTarget) return;
    const { entry, type } = createTarget;
    const name = createValue.trim();
    setCreateTarget(null);
    setCreateValue("");

    const parentPath = entry.isDir ? entry.path : await dirname(entry.path);

    if (type === "file") {
      await onCreateFile(parentPath, name);
    } else {
      await onCreateFolder(parentPath, name);
    }
  }

  return (
    <>
      <ul className="tree__list" role="tree" aria-label="Project files">
        {roots.map((root) => (
        <TreeNode
          key={root.id}
          entry={{
            path: root.path,
            name: basename(root.path),
            isDir: root.type === "folder",
          }}
          depth={0}
          revision={revision}
          defaultExpanded={root.type === "folder"}
          rootId={root.id}
          onOpenFile={onOpenFile}
          onRequestRemove={requestRemove}
          onContextMenu={openContextMenu}
          interaction={interaction}
        />
        ))}
      </ul>
      {menu ? (
        <>
          <button
            type="button"
            className="tree-menu-dismiss"
            aria-label="Close file actions"
            onClick={() => setMenu(null)}
          />
          <div
            className="tree-context-menu"
            style={{ left: menu.x, top: menu.y }}
            role="menu"
            aria-label={`Actions for ${menu.entry.name}`}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setCreateValue("");
                setCreateTarget({ entry: menu.entry, type: "file" });
                setMenu(null);
              }}
            >
              <FilePlus size={14} />
              New File…
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setCreateValue("");
                setCreateTarget({ entry: menu.entry, type: "folder" });
                setMenu(null);
              }}
            >
              <FolderPlus size={14} />
              New Folder…
            </button>
            <div className="tree-context-menu__separator" role="separator" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                onCopyPath(menu.entry);
              }}
            >
              <Copy size={14} />
              Copy
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                onCutPath(menu.entry);
              }}
            >
              <Scissors size={14} />
              Cut
            </button>
            {clipboard
              ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = pasteTargetFor(menu.entry);
                    setMenu(null);
                    if (target !== null) void onPasteInto(target);
                  }}
                >
                  <ClipboardPaste size={14} />
                  {menu.entry.isDir
                    ? `Paste into “${menu.entry.name}”`
                    : "Paste into parent folder"}
                </button>
              )
              : null}
            <div className="tree-context-menu__separator" role="separator" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setRenameValue(menu.entry.name);
                setRenameTarget(menu.entry);
                setMenu(null);
              }}
            >
              Rename
            </button>
            <button
              type="button"
              role="menuitem"
              className="tree-context-menu__danger"
              onClick={() => {
                setDeleteTarget(menu.entry);
                setMenu(null);
              }}
            >
              Move to Trash…
            </button>
            {!menu.entry.isDir && documentKindForPath(menu.entry.path) === "likec4" ? (
              <>
                <div className="tree-context-menu__separator" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    void onExportC4(menu.entry.path);
                  }}
                >
                  <Network size={14} />
                  Export to Draw.io
                </button>
              </>
            ) : null}
            {menu.root ? (
              <>
                <div className="tree-context-menu__separator" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    requestRemove(menu.root!);
                    setMenu(null);
                  }}
                >
                  Remove from project…
                </button>
              </>
            ) : null}
          </div>
        </>
      ) : null}
      {renameTarget ? (
        <div className="confirm-backdrop">
          <section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="rename-title">
            <h2 id="rename-title">Rename item</h2>
            <label className="tree-rename-label">
              Name
              <input
                autoFocus
                value={renameValue}
                onChange={(event) => setRenameValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void confirmRename();
                  if (event.key === "Escape") setRenameTarget(null);
                }}
              />
            </label>
            <div className="confirm-dialog__actions">
              <button type="button" onClick={() => setRenameTarget(null)}>Cancel</button>
              <button type="button" onClick={() => void confirmRename()}>Rename</button>
            </div>
          </section>
        </div>
      ) : null}
      {deleteTarget ? (
        <div className="confirm-backdrop">
          <section className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="trash-title">
            <h2 id="trash-title">Move to Trash?</h2>
            <p>
              Move <strong>{deleteTarget.name}</strong>{deleteTarget.isDir ? " and its contents" : ""} to the system Trash?
              {documents.some((document) => document.path === deleteTarget.path || (deleteTarget.isDir && document.path !== null && isWithinRoot(document.path, deleteTarget.path)))
                ? " Open tabs will remain open as detached buffers."
                : ""}
            </p>
            <div className="confirm-dialog__actions">
              <button type="button" onClick={() => setDeleteTarget(null)}>Cancel</button>
              <button type="button" className="confirm-dialog__remove" onClick={() => void confirmTrash()}>Move to Trash</button>
            </div>
          </section>
        </div>
      ) : null}
      {createTarget ? (
        <div className="confirm-backdrop">
          <section
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-title"
          >
            <h2 id="create-title">
              {createTarget.type === "file" ? "New File" : "New Folder"}
            </h2>
            <label className="tree-rename-label">
              Name
              <input
                autoFocus
                value={createValue}
                onChange={(event) => setCreateValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void confirmCreate();
                  if (event.key === "Escape") setCreateTarget(null);
                }}
              />
            </label>
            <div className="confirm-dialog__actions">
              <button type="button" onClick={() => setCreateTarget(null)}>
                Cancel
              </button>
              <button type="button" onClick={() => void confirmCreate()}>
                Create
              </button>
            </div>
          </section>
        </div>
      ) : null}
      {confirmation ? (
        <div className="confirm-backdrop">
          <section
            className="confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="remove-root-title"
            aria-describedby="remove-root-description"
          >
            <h2 id="remove-root-title">Remove from project?</h2>
            <p id="remove-root-description">
              Remove <strong>{basename(confirmation.root.path)}</strong> from this
              project? It will remain on disk.
            </p>
            {confirmation.dirtyDocuments.length > 0 ? (
              <p>
                {confirmation.dirtyDocuments.length === 1
                  ? `“${confirmation.dirtyDocuments[0].name}” has unsaved changes.`
                  : `${confirmation.dirtyDocuments.length} open files have unsaved changes.`}
                These tabs will stay open.
              </p>
            ) : null}
            {confirmation.detachedCount > 0 ? (
              <p>
                {confirmation.detachedCount} open tab
                {confirmation.detachedCount === 1 ? " will" : "s will"} stay
                open but become detached. Use Save As to save them elsewhere.
              </p>
            ) : (
              <p>Open tabs covered by other project roots will remain attached.</p>
            )}
            <div className="confirm-dialog__actions">
              <button type="button" onClick={() => setConfirmation(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="confirm-dialog__remove"
                onClick={confirmRemove}
              >
                Remove from project
              </button>
            </div>
          </section>
        </div>
      ) : null}
      {drag ? (
        <div
          className="tree-drag-ghost"
          style={{ left: drag.x + 14, top: drag.y + 14 }}
          aria-hidden="true"
        >
          {drag.entry.isDir ? <Folder size={12} /> : <File size={12} />}
          <span>{drag.entry.name}</span>
          <span className="tree-drag-ghost__mode">
            {drag.copy ? "copy" : "move"}
          </span>
        </div>
      ) : null}
    </>
  );
}
