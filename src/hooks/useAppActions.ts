import { useEffect, useMemo, useRef } from "react";
import { EditorView } from "@codemirror/view";
import { dirname, join } from "@tauri-apps/api/path";
import {
  open as openDialog,
  save as saveDialog,
} from "@tauri-apps/plugin-dialog";
import type {
  Project,
  ProjectRoot,
  ProjectRootType,
  ViewMode,
} from "../types";
import {
  documentKindForPath,
  documentLanguageForPath,
  isDocumentDirty,
} from "../types";
import { errorMessage, fileSystem, isAppError } from "../lib/fs";
import type { EntryCollision, SearchHit } from "../lib/fs";
import { planEditorDrop, planExplorerDrop } from "../lib/drops";
import { parseProjectFile, serializeProject } from "../lib/projectFile";
import { findMatches } from "../lib/search";
import { basename } from "../lib/utils";
import {
  findDocumentByPath,
  selectActiveDocument,
  selectDirtyDocuments,
  useDocumentStore,
} from "../stores/documentStore";
import { useProjectStore } from "../stores/projectStore";
import { useSearchStore } from "../stores/searchStore";
import { useClipboardStore } from "../stores/clipboardStore";
import type { TreeSelection } from "../stores/clipboardStore";
import { useConfirmStore } from "../stores/confirmStore";
import { useToastStore } from "../stores/toastStore";
import { useUiStore } from "../stores/uiStore";

export interface AppActions {
  newProject: () => Promise<void>;
  openProject: () => Promise<void>;
  openProjectFolder: () => Promise<void>;
  saveProject: () => Promise<void>;
  saveProjectAs: () => Promise<void>;
  newFile: () => void;
  addFile: () => Promise<void>;
  addFolder: () => Promise<void>;
  removeRoot: (rootId: string) => Promise<void>;
  addDroppedPaths: (paths: string[]) => Promise<void>;
  openDroppedFiles: (paths: string[]) => Promise<void>;
  renamePath: (path: string, newName: string, isFolder: boolean) => Promise<void>;
  trashPath: (path: string, isFolder: boolean) => Promise<void>;
  copyPath: (entry: TreeSelection) => void;
  cutPath: (entry: TreeSelection) => void;
  pasteInto: (targetDir: string) => Promise<void>;
  moveEntryTo: (
    entry: TreeSelection,
    targetDir: string,
    asCopy: boolean,
  ) => Promise<void>;
  createFile: (parentPath: string, name: string) => Promise<void>;
  createFolder: (parentPath: string, name: string) => Promise<void>;
  exportC4File: (path: string) => Promise<void>;
  openFile: (path: string) => Promise<void>;
  saveFile: () => Promise<void>;
  closeFile: (id?: string) => Promise<void>;
  closeAllFiles: () => Promise<void>;
  closeOtherFiles: (id: string) => void;
  togglePinTab: (id: string) => void;
  activateFile: (id: string) => void;
  cycleTab: (direction: 1 | -1) => void;
  toggleSidebar: () => void;
  setViewMode: (mode: ViewMode) => void;
  openFind: () => void;
  closeFind: () => void;
  findNext: () => void;
  findPrevious: () => void;
  openProjectSearch: () => void;
  activateProjectSearch: () => void;
  closeProjectSearch: () => void;
  runProjectSearch: () => Promise<void>;
  openSearchResult: (hit: SearchHit) => Promise<void>;
  resetLayout: () => void;
  showAbout: () => void;
}

let untitledSequence = 1;

function nextUntitledName(): string {
  const existing = new Set(
    useDocumentStore.getState().documents.map((doc) => doc.name),
  );

  let name = "Untitle";
  while (existing.has(name)) {
    name = `Untitle-${untitledSequence++}`;
  }

  return name;
}

function createRootId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  return `root-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isValidFileName(name: string): boolean {
  return (
    name.trim().length > 0 &&
    name !== "." &&
    name !== ".." &&
    !/[\\/]/.test(name)
  );
}

function createRoot(path: string, type: ProjectRootType): ProjectRoot {
  return { id: createRootId(), path, type };
}

/**
 * Sends the full set of workspace roots to Rust. Rust canonicalizes them and
 * stores them as the only paths its filesystem commands may touch.
 */
async function authorizeRoots(roots: ProjectRoot[]): Promise<ProjectRoot[]> {
  const canonical = await fileSystem.setProjectRoots(
    roots.map((root) => root.path),
  );

  return roots.map((root, index) => ({
    ...root,
    path: canonical[index] ?? root.path,
  }));
}

function ensureProjectExtension(path: string): string {
  return /\.(ya?ml)$/i.test(path) ? path : `${path}.yaml`;
}

function projectNameFromPath(path: string): string {
  const name = basename(path)
    .replace(/\.(ya?ml)$/i, "")
    .trim();

  return name || "Untitled Project";
}

function isUntitledProjectName(name: string): boolean {
  return !name.trim() || name === "Untitled Project";
}

function defaultProjectFileName(name: string): string {
  const base = (name.trim() || "Untitled Project").replace(
    /[/\\:*?"<>|]/g,
    "-",
  );

  return `${base}.yaml`;
}

/**
 * Picks a sensible folder for the first save of an untitled document.
 */
async function defaultSavePath(fileName: string): Promise<string | undefined> {
  const state = useProjectStore.getState();
  const folderRoots = state.project.roots.filter(
    (root) => root.type === "folder",
  );
  const directory =
    folderRoots.find((root) => root.path === state.projectPath) ??
    folderRoots[0];

  if (!directory) return undefined;

  try {
    return await join(directory.path, fileName);
  } catch {
    return undefined;
  }
}

/**
 * Picks a sensible location for the first Save Project As.
 */
async function defaultProjectSavePath(
  projectName: string,
): Promise<string | undefined> {
  const state = useProjectStore.getState();

  if (state.projectFilePath) return state.projectFilePath;

  const folderRoots = state.project.roots.filter(
    (root) => root.type === "folder",
  );
  const directory =
    folderRoots.find((root) => root.path === state.projectPath) ??
    folderRoots[0];
  const fileName = defaultProjectFileName(projectName);

  if (!directory) return fileName;

  try {
    return await join(directory.path, fileName);
  } catch {
    return fileName;
  }
}

function keptOpenSuffix(kept: number): string {
  if (kept <= 0) return "";

  return ` ${kept} pinned or unsaved tab${kept === 1 ? "" : "s"} kept open.`;
}

function selectedEditorText(): string {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return "";

  const view = EditorView.findFromDOM(active);
  if (view === null) return "";

  const { from, to } = view.state.selection.main;
  if (to <= from) return "";

  const selected = view.state.sliceDoc(from, to);
  if (selected.length > 100 || /[\r\n]/.test(selected)) return "";

  return selected;
}

function ensureFindableView(): void {
  if (useUiStore.getState().viewMode === "preview") {
    useUiStore.getState().setViewMode("split");
  }
}

/**
 * Identity for the current project roots. Results are invalidated when this
 * changes; sorting keeps the identity stable if root order changes.
 */
function currentProjectRootsKey(): string {
  return useProjectStore
    .getState()
    .project.roots.map((root) => `${root.type}:${root.path}`)
    .sort()
    .join("\n");
}

export function useAppActions(): AppActions {
  const push = useToastStore((state) => state.push);
  const workspaceEpoch = useRef(0);
  const openSequence = useRef(0);

  // Project-wide results belong to the roots that produced them.
  useEffect(() => {
    const syncRoots = () =>
      useSearchStore.getState().syncProjectRoots(currentProjectRootsKey());

    syncRoots();
    return useProjectStore.subscribe(syncRoots);
  }, []);

  return useMemo<AppActions>(() => {
    function reportError(error: unknown): void {
      push(errorMessage(error), "error", 7000);
    }

    async function confirmDiscard(
      title: string,
      message: string,
    ): Promise<boolean> {
      const dirtyDocuments = selectDirtyDocuments(useDocumentStore.getState());
      const projectDirty = useProjectStore.getState().dirty;

      if (dirtyDocuments.length === 0 && !projectDirty) return true;

      const detail =
        dirtyDocuments.length > 0
          ? dirtyDocuments.length === 1
            ? `“${dirtyDocuments[0].name}” has unsaved changes.`
            : `${dirtyDocuments.length} open files have unsaved changes.`
          : "The project has unsaved changes.";

      return useConfirmStore.getState().requestConfirm({
        title,
        message,
        detail,
        confirmLabel: "Yes, discard",
        cancelLabel: "No",
      });
    }

    async function actionsOpenFile(path: string): Promise<void> {
      const existing = findDocumentByPath(useDocumentStore.getState(), path);
      if (existing) {
        useSearchStore.getState().deactivateProjectSearch();
        useDocumentStore.getState().activateDocument(existing.id);
        return;
      }

      const epoch = workspaceEpoch.current;
      const sequence = ++openSequence.current;

      try {
        const kindHint = documentKindForPath(path);

        if (kindHint === "image") {
          const image = await fileSystem.readImageFile(path);
          if (workspaceEpoch.current !== epoch) return;

          const state = useDocumentStore.getState();
          const alreadyOpen = findDocumentByPath(state, image.path);
          if (alreadyOpen) {
            useSearchStore.getState().deactivateProjectSearch();
            state.activateDocument(alreadyOpen.id);
            return;
          }

          useSearchStore.getState().deactivateProjectSearch();
          state.openDocument(
            {
              path: image.path,
              name: basename(image.path),
              kind: "image",
              language: null,
              image: {
                mimeType: image.mimeType,
                dataUrl: image.dataUrl,
              },
              content: "",
              savedContent: "",
              size: image.size,
              modifiedMs: image.modifiedMs,
            },
            sequence === openSequence.current,
          );
          return;
        }

        const file = await fileSystem.readTextFile(path);
        if (workspaceEpoch.current !== epoch) return;

        const state = useDocumentStore.getState();
        const alreadyOpen = findDocumentByPath(state, file.path);
        if (alreadyOpen) {
          useSearchStore.getState().deactivateProjectSearch();
          state.activateDocument(alreadyOpen.id);
          return;
        }

        const kind = documentKindForPath(file.path);

        useSearchStore.getState().deactivateProjectSearch();
        state.openDocument(
          {
            path: file.path,
            name: basename(file.path),
            kind,
            language: documentLanguageForPath(file.path, kind),
            image: null,
            content: file.content,
            savedContent: file.content,
            size: file.size,
            modifiedMs: file.modifiedMs,
          },
          sequence === openSequence.current,
        );
      } catch (error) {
        if (workspaceEpoch.current !== epoch) return;

        if (isAppError(error) && error.code === "binary_file") {
          push(
            "This file contains binary data and cannot be opened as text.",
            "error",
          );
          return;
        }

        reportError(error);
      }
    }

    /**
     * Replaces the contents of an existing tab with the current on-disk file.
     * Used after the user chooses to discard local edits on a save conflict.
     */
    async function reloadDocument(id: string, path: string): Promise<void> {
      try {
        const file = await fileSystem.readTextFile(path);
        const kind = documentKindForPath(file.path);

        useDocumentStore.getState().replaceDocument(id, {
          path: file.path,
          name: basename(file.path),
          kind,
          language: documentLanguageForPath(file.path, kind),
          image: null,
          content: file.content,
          savedContent: file.content,
          size: file.size,
          modifiedMs: file.modifiedMs,
        });
      } catch (error) {
        reportError(error);
      }
    }

    async function writeProjectFile(
      target: string,
      expectedModifiedMs: number | null,
      deriveName: boolean,
    ): Promise<{ path: string; name: string }> {
      const state = useProjectStore.getState();
      const name =
        deriveName && isUntitledProjectName(state.project.name)
          ? projectNameFromPath(target)
          : state.project.name;
      const yaml = serializeProject({ ...state.project, name });
      const authorization = await fileSystem.authorizeNewFile(target);
      const result = await fileSystem.writeTextFile(
        authorization.path,
        yaml,
        expectedModifiedMs,
      );

      useProjectStore.getState().markProjectSaved({
        path: result.path,
        modifiedMs: result.modifiedMs,
        name,
      });

      return { path: result.path, name };
    }

    async function saveProjectAsAction(): Promise<void> {
      const state = useProjectStore.getState();

      if (state.project.roots.length === 0) {
        push("Add a folder or file before saving the project.", "warning");
        return;
      }

      try {
        const selected = await saveDialog({
          title: "Save Project As",
          defaultPath: await defaultProjectSavePath(state.project.name),
          filters: [{ name: "Project files", extensions: ["yaml", "yml"] }],
        });

        if (selected === null) return;

        const saved = await writeProjectFile(
          ensureProjectExtension(selected),
          null,
          true,
        );

        push(`Saved project "${saved.name}".`, "success");
      } catch (error) {
        reportError(error);
      }
    }

    async function saveProjectAction(): Promise<void> {
      const state = useProjectStore.getState();

      if (state.project.roots.length === 0) {
        push("Add a folder or file before saving the project.", "warning");
        return;
      }

      if (!state.projectFilePath) {
        await saveProjectAsAction();
        return;
      }

      const target = state.projectFilePath;

      try {
        const saved = await writeProjectFile(
          target,
          state.projectFileModifiedMs,
          false,
        );
        push(`Saved project "${saved.name}".`, "success");
      } catch (error) {
        if (!isAppError(error) || error.code !== "conflict") {
          reportError(error);
          return;
        }

        const overwrite = window.confirm(
          "The project file changed on disk since it was opened. Overwrite it with the current project?",
        );
        if (!overwrite) return;

        try {
          const saved = await writeProjectFile(target, null, false);
          push(`Saved project "${saved.name}".`, "success");
        } catch (retryError) {
          reportError(retryError);
        }
      }
    }

    async function newProjectAction(): Promise<void> {
      if (
        !(await confirmDiscard(
          "Create a new project?",
          "Creating a new project will discard the current workspace and any unsaved changes.",
        ))
      ) {
        return;
      }

      workspaceEpoch.current += 1;
      useDocumentStore.getState().closeAllDocuments();
      useProjectStore.getState().newProject();

      // A new workspace starts empty, so revoke access to the old project's
      // paths until the user adds a folder or file.
      try {
        await fileSystem.setProjectRoots([]);
      } catch (error) {
        reportError(error);
      }

      push("New project created.", "success");
    }

    async function openProjectAction(): Promise<void> {
      if (
        !(await confirmDiscard(
          "Open another project?",
          "Opening another project will discard the current workspace and any unsaved changes.",
        ))
      ) {
        return;
      }

      try {
        const selected = await openDialog({
          multiple: false,
          title: "Open project file",
          filters: [{ name: "Project files", extensions: ["yaml", "yml"] }],
        });

        if (selected === null) return;

        // The project file must be readable before its roots are authorized.
        // This grants access to the exact file, not to its whole folder.
        const authorization = await fileSystem.authorizeNewFile(selected);
        const file = await fileSystem.readTextFile(authorization.path);
        const data = parseProjectFile(file.content);
        const roots = data.roots.map((root) =>
          createRoot(root.path, root.type),
        );
        const canonicalRoots = await authorizeRoots(roots);
        const project: Project = {
          version: 1,
          name: data.name,
          roots: canonicalRoots,
        };

        workspaceEpoch.current += 1;
        useProjectStore.getState().replaceProject(project, null);
        useProjectStore.getState().setProjectFile(file.path, file.modifiedMs);
        useDocumentStore.getState().closeAllDocuments();
        push(`Project "${project.name}" opened.`, "success");
      } catch (error) {
        reportError(error);
      }
    }

    async function openProjectFolderAction(): Promise<void> {
      if (
        !(await confirmDiscard(
          "Open another project?",
          "Opening another project will discard the current workspace and any unsaved changes.",
        ))
      ) {
        return;
      }

      try {
        const selected = await openDialog({
          directory: true,
          multiple: false,
          recursive: true,
          title: "Open folder as project",
        });

        if (selected === null) return;

        const roots = await authorizeRoots([createRoot(selected, "folder")]);
        const name = basename(roots[0].path) || "Untitled Project";
        const project: Project = { version: 1, name, roots };

        workspaceEpoch.current += 1;
        useProjectStore.getState().replaceProject(project, roots[0].path);
        useProjectStore.getState().markDirty();
        useDocumentStore.getState().closeAllDocuments();
        push(`Opened folder "${name}" as a project.`, "success");
      } catch (error) {
        reportError(error);
      }
    }

    function parentOf(path: string): string | null {
      const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
      return index > 0 ? path.slice(0, index) : null;
    }

    /**
     * Runs one copy/move, asking Replace / Keep both / Cancel on a name
     * collision (the Rust command fails with `already_exists` first).
     */
    async function transferEntry(
      entry: TreeSelection,
      targetDir: string,
      mode: "copy" | "cut",
    ): Promise<void> {
      const run = (collision: EntryCollision) =>
        mode === "copy"
          ? fileSystem.copyEntry(entry.path, targetDir, collision)
          : fileSystem.moveEntry(entry.path, targetDir, collision);

      let result;
      try {
        result = await run("fail");
      } catch (error) {
        if (!isAppError(error) || error.code !== "already_exists") {
          reportError(error);
          return;
        }

        const choice = await useConfirmStore.getState().requestChoice({
          title: "Item already exists",
          message: `“${entry.name}” already exists in “${basename(targetDir)}”.`,
          detail:
            "Replace overwrites the existing item. Keep both stores the new one under a copied name.",
          options: [
            { value: "replace", label: "Replace", danger: true },
            { value: "rename", label: "Keep both" },
            { value: "cancel", label: "Cancel" },
          ],
        });

        if (choice !== "replace" && choice !== "rename") return;

        try {
          result = await run(choice);
        } catch (retryError) {
          reportError(retryError);
          return;
        }
      }

      const finalName = basename(result.path);
      const kept = finalName !== entry.name ? ` Kept as “${finalName}”.` : "";
      push(
        `${mode === "copy" ? "Copied" : "Moved"} “${entry.name}” into “${basename(targetDir)}”.${kept}`,
        "success",
      );

      if (mode === "cut") {
        // Open tabs must follow the entry to its new location.
        useDocumentStore
          .getState()
          .renameDocumentsUnderPath(entry.path, entry.isDir, result.path);
        useClipboardStore.getState().setClipboard(null);
      }
      useProjectStore.getState().bumpExplorerRevision();
    }

    return {
      newProject: newProjectAction,
      openProject: openProjectAction,
      openProjectFolder: openProjectFolderAction,
      saveProject: saveProjectAction,
      saveProjectAs: saveProjectAsAction,

      newFile: () => {
        openSequence.current += 1;
        useSearchStore.getState().deactivateProjectSearch();
        useDocumentStore.getState().openDocument({
          path: null,
          name: nextUntitledName(),
          kind: "markdown",
          language: null,
          image: null,
          content: "",
          savedContent: "",
          size: 0,
          modifiedMs: null,
        });
        push("New file created. Save it to keep your changes.", "info");
      },

      addFolder: async () => {
        try {
          const selected = await openDialog({
            directory: true,
            multiple: false,
            recursive: true,
            title: "Add folder to workspace",
          });

          if (selected === null) return;

          const currentRoots = useProjectStore.getState().project.roots;
          if (currentRoots.some((root) => root.path === selected)) {
            push("That folder is already part of the workspace.", "info");
            return;
          }

          const roots = await authorizeRoots([
            ...currentRoots,
            createRoot(selected, "folder"),
          ]);

          useProjectStore.getState().setRoots(roots);
          push(`Added folder "${basename(selected)}".`, "success");
        } catch (error) {
          reportError(error);
        }
      },

      addFile: async () => {
        try {
          const selected = await openDialog({
            multiple: false,
            title: "Add file to workspace",
          });

          if (selected === null) return;

          const currentRoots = useProjectStore.getState().project.roots;
          if (currentRoots.some((root) => root.path === selected)) {
            push("That file is already part of the workspace.", "info");
            return;
          }

          const nextRoot = createRoot(selected, "file");
          const roots = await authorizeRoots([...currentRoots, nextRoot]);

          useProjectStore.getState().setRoots(roots);
          push(`Added file "${basename(selected)}".`, "success");

          // Selecting a single file is an explicit request to edit it.
          await actionsOpenFile(roots[roots.length - 1].path);
        } catch (error) {
          reportError(error);
        }
      },

      addDroppedPaths: async (paths) => {
        const currentRoots = useProjectStore.getState().project.roots;
        const plan = await planExplorerDrop(
          paths,
          currentRoots.map((root) => root.path),
          (path) => fileSystem.authorizeNewFile(path),
        );

        for (const duplicate of plan.duplicates) {
          push(
            `"${basename(duplicate)}" is already part of the workspace.`,
            "info",
          );
        }
        for (const error of plan.errors) {
          reportError(error);
        }

        if (plan.roots.length === 0) return;

        try {
          // One replacement for the whole allowlist; also canonicalizes the
          // folder paths and revokes the exact-file probes that dedupe skipped.
          const roots = await authorizeRoots([
            ...currentRoots,
            ...plan.roots.map((draft) => createRoot(draft.path, draft.type)),
          ]);

          useProjectStore.getState().setRoots(roots);
          push(
            plan.roots.length === 1
              ? `Added "${basename(plan.roots[0].path)}" to the project.`
              : `Added ${plan.roots.length} items to the project.`,
            "success",
          );

          // Same convenience as the Add File action: dropped files open too.
          for (const filePath of plan.filesToOpen) {
            await actionsOpenFile(filePath);
          }
        } catch (error) {
          reportError(error);
        }
      },

      openDroppedFiles: async (paths) => {
        // Authorizes the exact file in the Rust policy (least privilege)
        // without touching the project roots: a drop on the editor means
        // "load it", not "add it to the project". Folders are intentionally
        // ignored on the editor panel; they belong to the Explorer.
        const plan = await planEditorDrop(
          paths,
          (path) => fileSystem.authorizeNewFile(path),
        );

        for (const error of plan.errors) {
          reportError(error);
        }

        for (const filePath of plan.filesToOpen) {
          await actionsOpenFile(filePath);
        }
      },

      renamePath: async (path: string, newName: string, isFolder: boolean) => {
        const oldName = basename(path);
        try {
          if (!newName.trim() || newName === "." || newName === ".." || /[\\/]/.test(newName)) {
            push("Enter a valid name without a path separator.", "warning");
            return;
          }
          const result = await fileSystem.renameEntry(path, newName);
          useDocumentStore
            .getState()
            .renameDocumentsUnderPath(path, isFolder, result);
          useProjectStore.getState().renameRootPath(path, result);
          useProjectStore.getState().bumpExplorerRevision();
          push(`Renamed "${oldName}" to "${basename(result)}".`, "success");
        } catch (error) {
          reportError(error);
        }
      },

      trashPath: async (path: string, isFolder: boolean) => {
        try {
          await fileSystem.trashEntry(path);
          useDocumentStore
            .getState()
            .detachDocumentsUnderPath(path, isFolder);
          useProjectStore.getState().removeRootsUnderPath(path);
          useProjectStore.getState().bumpExplorerRevision();
          push(`Moved "${basename(path)}" to Trash.`, "success");
        } catch (error) {
          reportError(error);
        }
      },

      copyPath: (entry) => {
        useClipboardStore.getState().setClipboard({ ...entry, mode: "copy" });
        useClipboardStore.getState().setSelection(entry);
        push(`Copied “${entry.name}”. Pick a folder and paste.`, "info", 4000);
      },

      cutPath: (entry) => {
        useClipboardStore.getState().setClipboard({ ...entry, mode: "cut" });
        useClipboardStore.getState().setSelection(entry);
        push(
          `Cut “${entry.name}”. Pick a folder and paste, or press Esc to cancel.`,
          "info",
          4000,
        );
      },

      pasteInto: async (targetDir) => {
        const clipboard = useClipboardStore.getState().clipboard;
        if (!clipboard) return;

        if (
          clipboard.mode === "cut" &&
          parentOf(clipboard.path) === targetDir
        ) {
          push(
            `“${clipboard.name}” is already in “${basename(targetDir)}”.`,
            "info",
          );
          return;
        }

        await transferEntry(clipboard, targetDir, clipboard.mode);
      },

      moveEntryTo: async (entry, targetDir, asCopy) => {
        if (!asCopy && parentOf(entry.path) === targetDir) {
          push(`“${entry.name}” is already in “${basename(targetDir)}”.`, "info");
          return;
        }

        await transferEntry(entry, targetDir, asCopy ? "copy" : "cut");
      },

      createFile: async (parentPath: string, name: string) => {
        if (!isValidFileName(name)) {
          push("Enter a valid name without a path separator.", "warning");
          return;
        }

        try {
          const target = await join(parentPath, name);
          const info = await fileSystem.createFile(target);
          useProjectStore.getState().bumpExplorerRevision();
          await actionsOpenFile(info.path);
          push(`Created file "${info.name}".`, "success");
        } catch (error) {
          reportError(error);
        }
      },

      createFolder: async (parentPath: string, name: string) => {
        if (!isValidFileName(name)) {
          push("Enter a valid name without a path separator.", "warning");
          return;
        }

        try {
          const target = await join(parentPath, name);
          await fileSystem.createFolder(target);
          useProjectStore.getState().bumpExplorerRevision();
          push(`Created folder "${name}".`, "success");
        } catch (error) {
          reportError(error);
        }
      },

      exportC4File: async (path: string) => {
        const exportingToastId = push(
          `Exporting "${basename(path)}" as Draw.io…`,
          "info",
        );

        try {
          const file = await fileSystem.readTextFile(path);
          const { parseC4Source } = await import("../lib/likec4");
          const parsed = await parseC4Source(file.content);

          if (!parsed.ok) {
            push(
              `Could not parse "${basename(path)}": ${parsed.error}`,
              "error",
              7000,
            );
            return;
          }

          if (parsed.views.length === 0) {
            push(`"${basename(path)}" does not declare any views.`, "warning");
            return;
          }

          const dir = await dirname(path);
          const base = basename(path).replace(/\.[^.]+$/, "");

          const { generateDrawioMulti } = await import("@likec4/generators");
          const viewModels = Array.from(parsed.model.views());
          const xml = generateDrawioMulti(viewModels);
          const target = await join(dir, `${base}.drawio`);
          const auth = await fileSystem.authorizeNewFile(target);
          const result = await fileSystem.writeTextFile(auth.path, xml, null);
          useProjectStore.getState().bumpExplorerRevision();
          useToastStore.getState().dismiss(exportingToastId);
          push(
            `Exported ${viewModels.length} view${viewModels.length === 1 ? "" : "s"} to "${basename(result.path)}".`,
            "success",
          );
        } catch (error) {
          reportError(error);
        }
      },

      removeRoot: async (rootId: string) => {
        const projectState = useProjectStore.getState();
        const root = projectState.project.roots.find((item) => item.id === rootId);
        if (!root) return;

        const remainingProjectRoots = projectState.project.roots.filter(
          (item) => item.id !== rootId,
        );
        try {
          const remainingRoots = remainingProjectRoots;
          // Update the OS-side allowlist only after all remaining paths have
          // been validated. A failed authorization leaves the project intact.
          const roots = await authorizeRoots(remainingRoots);

          // Detached documents have no authorized old path, so Save uses the
          // Save As flow and can explicitly authorize a new destination.
          // Preserve the open buffers, but detach them from the removed path so
          // they cannot accidentally write back to a root no longer authorized.
          useDocumentStore
            .getState()
            .detachDocumentsUnderRoot(
              root.path,
              root.type === "folder",
              roots.map((r) => ({ path: r.path, type: r.type })),
            );

          // Confirmed removal only changes the workspace roots and the native
          // filesystem allowlist. It does not delete anything from disk.
          useProjectStore.getState().setRoots(roots);
          push(
            `Removed "${basename(root.path)}" from the project. It remains on disk.`,
            "success",
          );
        } catch (error) {
          reportError(error);
        }
      },

      openFile: async (path: string) => {
        await actionsOpenFile(path);
      },

      saveFile: async () => {
        const active = selectActiveDocument(useDocumentStore.getState());
        if (!active) {
          push("No file is open.", "info");
          return;
        }

        if (active.kind === "image") {
          push("Images are read-only in this editor.", "info");
          return;
        }

        const {
          id,
          path: currentPath,
          content,
          modifiedMs,
          name,
          kind,
        } = active;

        try {
          if (currentPath === null) {
            const selected = await saveDialog({
              title: "Save File",
              defaultPath: await defaultSavePath(name),
            });

            if (selected === null) return;

            const target = selected;
            const authorization = await fileSystem.authorizeNewFile(target);

            const alreadyOpen = findDocumentByPath(
              useDocumentStore.getState(),
              authorization.path,
            );
            if (alreadyOpen && alreadyOpen.id !== id) {
              useDocumentStore.getState().activateDocument(alreadyOpen.id);
              push(
                `"${alreadyOpen.name}" is already open in another tab. Choose a different path or close that tab first.`,
                "warning",
                7000,
              );
              return;
            }

            const result = await fileSystem.writeTextFile(
              authorization.path,
              content,
              null,
            );

            const savedKind = documentKindForPath(result.path);

            useDocumentStore.getState().markSaved({
              id,
              path: result.path,
              name: basename(result.path),
              kind: savedKind,
              language: documentLanguageForPath(result.path, savedKind),
              image: null,
              content,
              size: result.size,
              modifiedMs: result.modifiedMs,
            });

            if (authorization.added) {
              const roots = useProjectStore.getState().project.roots;
              if (!roots.some((root) => root.path === authorization.path)) {
                useProjectStore
                  .getState()
                  .addRoot(createRoot(authorization.path, "file"));
              }
            }

            useProjectStore.getState().bumpExplorerRevision();
            push(`Saved "${basename(result.path)}".`, "success");
            return;
          }

          const result = await fileSystem.writeTextFile(
            currentPath,
            content,
            modifiedMs,
          );
          useDocumentStore.getState().markSaved({
            id,
            path: result.path,
            name,
            kind,
            language: active.language,
            image: active.image,
            content,
            size: result.size,
            modifiedMs: result.modifiedMs,
          });
          push(`Saved "${name}".`, "success");
        } catch (error) {
          if (
            currentPath !== null &&
            isAppError(error) &&
            error.code === "conflict"
          ) {
            const reload = window.confirm(
              `"${name}" changed on disk since it was opened. Reload the version on disk and discard your unsaved edits?`,
            );

            if (reload) {
              await reloadDocument(id, currentPath);
            }
            return;
          }

          reportError(error);
        }
      },

      closeFile: async (id?: string) => {
        const state = useDocumentStore.getState();
        const target = id
          ? (state.documents.find((doc) => doc.id === id) ?? null)
          : selectActiveDocument(state);

        if (!target) return;

        if (
          isDocumentDirty(target) &&
          !(await useConfirmStore.getState().requestConfirm({
            title: "Close tab?",
            message: `Closing "${target.name}" will discard its unsaved changes.`,
            confirmLabel: "Yes, discard",
            cancelLabel: "No",
          }))
        ) {
          return;
        }

        useDocumentStore.getState().closeDocument(target.id);
        push(`Closed "${target.name}".`, "info");
      },

      closeAllFiles: async () => {
        const state = useDocumentStore.getState();
        if (state.documents.length === 0) return;

        // Pinned and unsaved tabs survive Close All. Nothing is discarded,
        // so no confirmation prompt is needed.
        const closable = state.documents.filter(
          (doc) => !doc.pinned && !isDocumentDirty(doc),
        );

        if (closable.length === 0) {
          push("All open tabs are pinned or have unsaved changes.", "info");
          return;
        }

        useDocumentStore
          .getState()
          .closeDocuments(closable.map((doc) => doc.id));
        push(
          `Closed ${closable.length} file${closable.length === 1 ? "" : "s"}.${keptOpenSuffix(state.documents.length - closable.length)}`,
          "info",
        );
      },

      closeOtherFiles: (id) => {
        const state = useDocumentStore.getState();
        const target = state.documents.find((doc) => doc.id === id);
        if (!target) return;

        // Same protection as Close All: pinned and unsaved tabs stay open,
        // and the clicked tab itself is never closed.
        const closable = state.documents.filter(
          (doc) => doc.id !== id && !doc.pinned && !isDocumentDirty(doc),
        );
        const kept = state.documents.length - closable.length - 1;

        if (closable.length === 0) {
          push(
            kept > 0
              ? `Nothing else to close.${keptOpenSuffix(kept)}`
              : "No other tabs to close.",
            "info",
          );
          return;
        }

        useDocumentStore
          .getState()
          .closeDocuments(closable.map((doc) => doc.id));
        useDocumentStore.getState().activateDocument(id);
        push(
          `Closed ${closable.length} file${closable.length === 1 ? "" : "s"}.${keptOpenSuffix(kept)}`,
          "info",
        );
      },

      togglePinTab: (id) => {
        const doc = useDocumentStore
          .getState()
          .documents.find((item) => item.id === id);
        if (!doc) return;

        useDocumentStore.getState().toggleDocumentPinned(id);
        push(
          doc.pinned ? `Unpinned "${doc.name}".` : `Pinned "${doc.name}".`,
          "info",
        );
      },

      activateFile: (id) => {
        useSearchStore.getState().deactivateProjectSearch();
        useDocumentStore.getState().activateDocument(id);
      },

      cycleTab: (direction) => {
        useSearchStore.getState().deactivateProjectSearch();
        useDocumentStore.getState().cycleDocument(direction);
      },

      toggleSidebar: () => useUiStore.getState().toggleSidebar(),

      setViewMode: (mode) => useUiStore.getState().setViewMode(mode),

      openFind: () => {
        const doc = selectActiveDocument(useDocumentStore.getState());
        if (!doc || doc.kind === "image") {
          push("Open a text file to search in it.", "info");
          return;
        }

        useSearchStore.getState().deactivateProjectSearch();
        ensureFindableView();
        const selected = selectedEditorText();
        useSearchStore
          .getState()
          .openFind(selected.length > 0 ? selected : undefined);
      },

      closeFind: () => useSearchStore.getState().closeFind(),

      findNext: () => {
        const doc = selectActiveDocument(useDocumentStore.getState());
        const search = useSearchStore.getState();
        if (!doc || doc.kind === "image" || !search.findOpen) return;
        if (search.query.length === 0) return;

        ensureFindableView();
        const matchCount = findMatches(
          doc.content,
          search.query,
          search.caseSensitive,
        ).length;
        search.nextMatch(matchCount);
      },

      findPrevious: () => {
        const doc = selectActiveDocument(useDocumentStore.getState());
        const search = useSearchStore.getState();
        if (!doc || doc.kind === "image" || !search.findOpen) return;
        if (search.query.length === 0) return;

        ensureFindableView();
        const matchCount = findMatches(
          doc.content,
          search.query,
          search.caseSensitive,
        ).length;
        search.previousMatch(matchCount);
      },

      openProjectSearch: () => {
        if (useProjectStore.getState().project.roots.length === 0) {
          push(
            "Add a folder or file before searching the project.",
            "warning",
          );
          return;
        }

        useSearchStore.getState().openProjectSearch();
      },

      activateProjectSearch: () =>
        useSearchStore.getState().activateProjectSearch(),

      closeProjectSearch: () => useSearchStore.getState().closeProjectSearch(),

      runProjectSearch: async () => {
        const search = useSearchStore.getState();
        const query = search.projectQuery;

        if (query.length === 0) {
          push("Enter text to search for.", "warning");
          return;
        }

        if (useProjectStore.getState().project.roots.length === 0) {
          push(
            "Add a folder or file before searching the project.",
            "warning",
          );
          return;
        }

        const requestId = search.startProjectSearch(currentProjectRootsKey());

        try {
          const response = await fileSystem.searchInProject(query);
          useSearchStore.getState().finishProjectSearch(requestId, response);
        } catch (error) {
          useSearchStore
            .getState()
            .failProjectSearch(requestId, errorMessage(error));
        }
      },

      openSearchResult: async (hit: SearchHit) => {
        await actionsOpenFile(hit.path);

        const opened = findDocumentByPath(
          useDocumentStore.getState(),
          hit.path,
        );

        if (!opened) return;

        ensureFindableView();
        useSearchStore.getState().setProjectReveal({
          path: hit.path,
          line: hit.line,
          column: hit.column,
          match: hit.match,
        });
      },

      resetLayout: () => {
        useUiStore.getState().resetLayout();
        push("Layout reset.", "info");
      },

      showAbout: () => {
        push(
          "DocEng 0.1.0 — a project-based Markdown and text editor built with Tauri 2 + React.",
          "info",
          6500,
        );
      },
    };
  }, [push]);
}
