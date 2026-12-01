/**
 * Pure logic behind native OS drag & drop into the explorer and editor
 * panels. Kept free of React, Tauri APIs, and the DOM so it can run in the
 * node jest environment; the hook in `useFileDrop.ts` only wires these to
 * real events and stores.
 */
import type { ProjectRootType } from "../types";

export type FileDropZone = "sidebar" | "editor" | null;

/** A drafted project root; the hook turns it into a full ProjectRoot. */
export interface RootDraft {
  path: string;
  type: ProjectRootType;
}

export interface ExplorerDropPlan {
  /** New roots to add to the project, in drop order. */
  roots: RootDraft[];
  /** Canonical file paths that should also open in the editor. */
  filesToOpen: string[];
  /** Original dropped paths that were already part of the workspace. */
  duplicates: string[];
  /** Errors (other than duplicate/folder probes) for the caller to report. */
  errors: unknown[];
}

export interface EditorDropPlan {
  /** Canonical file paths to load into the editor. */
  filesToOpen: string[];
  /** Errors to report; folder rejections are intentionally not errors. */
  errors: unknown[];
}

/**
 * Minimal shape of `fileSystem.authorizeNewFile`: resolves with the canonical
 * path of a file and rejects directories with the `not_a_file` error code.
 */
export type FileAuthorizer = (path: string) => Promise<{ path: string }>;

/** Structural check for AppError with code "not_a_file" (see lib/fs.ts). */
export function isNotAFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "not_a_file"
  );
}

/**
 * Maps the element under a drop position to the receiving panel. Anything
 * outside the explorer and editor (menu bar, status bar, dialogs) is null.
 */
export function dropZoneForElement(
  element: { closest(selector: string): unknown } | null,
): FileDropZone {
  if (!element) return null;
  if (element.closest(".sidebar")) return "sidebar";
  if (element.closest(".editor")) return "editor";
  return null;
}

/**
 * Plans an Explorer-panel drop: every path is probed with `authorize`, files
 * become roots (and open as tabs), folders become folder roots, and paths
 * that duplicate the workspace (or the same batch twice) are collected for
 * an info toast instead of being added.
 */
export async function planExplorerDrop(
  paths: string[],
  knownRootPaths: string[],
  authorize: FileAuthorizer,
): Promise<ExplorerDropPlan> {
  const roots: RootDraft[] = [];
  const filesToOpen: string[] = [];
  const duplicates: string[] = [];
  const errors: unknown[] = [];
  const taken = new Set(knownRootPaths);

  for (const path of paths) {
    try {
      const authorization = await authorize(path);

      if (taken.has(authorization.path)) {
        duplicates.push(path);
        continue;
      }

      taken.add(authorization.path);
      roots.push({ path: authorization.path, type: "file" });
      filesToOpen.push(authorization.path);
    } catch (error) {
      if (isNotAFileError(error)) {
        if (taken.has(path)) {
          duplicates.push(path);
          continue;
        }

        taken.add(path);
        roots.push({ path, type: "folder" });
        continue;
      }

      errors.push(error);
    }
  }

  return { roots, filesToOpen, duplicates, errors };
}

/**
 * Plans an editor-panel drop: files are authorized for reading without
 * becoming project roots ("load it, don't add it"), folders are silently
 * ignored per the product decision, and remaining errors are reported.
 */
export async function planEditorDrop(
  paths: string[],
  authorize: FileAuthorizer,
): Promise<EditorDropPlan> {
  const filesToOpen: string[] = [];
  const errors: unknown[] = [];

  for (const path of paths) {
    try {
      filesToOpen.push((await authorize(path)).path);
    } catch (error) {
      if (isNotAFileError(error)) continue;
      errors.push(error);
    }
  }

  return { filesToOpen, errors };
}
