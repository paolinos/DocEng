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

/** A position in CSS pixels, as `document.elementFromPoint` expects. */
export interface DropPoint {
  x: number;
  y: number;
}

/** Live panel geometry in CSS pixels, used when DOM hit-testing misses. */
export interface DropBounds {
  sidebarLeft: number;
  sidebarRight: number;
  editorLeft: number;
  editorRight: number;
  bodyTop: number;
  bodyBottom: number;
}

/**
 * How far outside the panels' vertical band a drop position may sit and still
 * be routed by x. Covers the vertical error in native drop payloads (on
 * macOS the reported y is off by the title-bar inset, roughly 32 px).
 */
export const DROP_ZONE_TOLERANCE = 48;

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
 * Bounds fallback for drop positions that no DOM hit-test resolved. The
 * panels sit side by side, so x alone picks between them; y only has to be
 * inside the vertical band they occupy (plus tolerance).
 */
export function zoneFromBounds(
  point: DropPoint,
  bounds: DropBounds,
  tolerance: number = DROP_ZONE_TOLERANCE,
): FileDropZone {
  if (
    point.y < bounds.bodyTop - tolerance ||
    point.y > bounds.bodyBottom + tolerance
  ) {
    return null;
  }
  if (point.x >= bounds.sidebarLeft && point.x <= bounds.sidebarRight) {
    return "sidebar";
  }
  if (point.x >= bounds.editorLeft && point.x <= bounds.editorRight) {
    return "editor";
  }
  return null;
}

/**
 * Hit-test positions for one native drag-drop payload coordinate. Tauri
 * documents these positions as physical pixels, but the macOS backend
 * reports logical points (and the Web Inspector and display scaling add
 * more variance, see tauri-apps/tauri#10744 and tauri-apps/wry#1995), so
 * trusting one conversion is unreliable. The raw values are tried first:
 * if the payload really is physical, they overshoot the CSS-pixel viewport
 * and fail routing, and the divided candidate takes over.
 */
export function dropPointCandidates(
  position: DropPoint,
  devicePixelRatio: number,
): DropPoint[] {
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 1) {
    return [position];
  }
  return [
    position,
    { x: position.x / devicePixelRatio, y: position.y / devicePixelRatio },
  ];
}

/**
 * Resolves the receiving panel for a drop, tolerating wrong coordinate
 * units and small position errors:
 * 1. a DOM hit-test under any candidate position that lands inside a panel
 *    wins (this keeps dialogs and chrome above the panels blocking drops);
 * 2. if every candidate misses the viewport entirely (negative or
 *    oversized positions), fall back to routing by panel bounds;
 * 3. if a candidate hit real elements that simply are not in a panel
 *    (menu bar, dialogs), the drop is ignored.
 */
export function resolveDropZone(
  candidates: DropPoint[],
  hitTest: (point: DropPoint) => { closest(selector: string): unknown } | null,
  bounds: DropBounds,
): FileDropZone {
  const hits = candidates.map(hitTest);
  for (const hit of hits) {
    const zone = dropZoneForElement(hit);
    if (zone !== null) return zone;
  }
  if (hits.some((hit) => hit !== null)) return null;
  for (const point of candidates) {
    const zone = zoneFromBounds(point, bounds);
    if (zone !== null) return zone;
  }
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
