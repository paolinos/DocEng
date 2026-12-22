import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { AppActions } from "./useAppActions";
import {
  createDropRouter,
  dropPointCandidates,
  resolveDropZone,
} from "../lib/drops";
import type { DropBounds, DropPoint, FileDropZone } from "../lib/drops";
import { useUiStore } from "../stores/uiStore";

/**
 * Reads the live panel geometry. The editor must be mounted for any drop to
 * be routable; a collapsed or missing sidebar leaves no sidebar band.
 */
function readDropBounds(): DropBounds | null {
  const editor = document.querySelector<HTMLElement>(".editor");
  if (!editor) return null;

  const editorRect = editor.getBoundingClientRect();
  const sidebarRect =
    document.querySelector<HTMLElement>(".sidebar")?.getBoundingClientRect();

  return {
    sidebarLeft: sidebarRect?.left ?? -1,
    sidebarRight: sidebarRect?.right ?? -1,
    editorLeft: editorRect.left,
    editorRight: editorRect.right,
    bodyTop: Math.min(editorRect.top, sidebarRect?.top ?? editorRect.top),
    bodyBottom: Math.max(editorRect.bottom, sidebarRect?.bottom ?? 0),
  };
}

/**
 * Maps a raw native drag position to the panel that should receive the
 * drop. Anything outside the explorer and editor (menu bar, status bar,
 * resize handle, dialogs) is ignored.
 */
function zoneAt(position: DropPoint): FileDropZone {
  const bounds = readDropBounds();
  if (!bounds) return null;

  return resolveDropZone(
    dropPointCandidates(position, window.devicePixelRatio),
    (point) => document.elementFromPoint(point.x, point.y),
    bounds,
  );
}

/**
 * Routes native OS file drops (drag & drop from the system file manager) to
 * the explorer or the editor panel based on where the pointer was released.
 *
 * With `dragDropEnabled` (the Tauri default) the webview does not receive
 * DOM drag events for external files; paths arrive through the webview's
 * drag-drop event. Tauri documents its position as physical pixels, but the
 * value varies by platform and version (macOS reports logical points offset
 * by the title-bar inset, see tauri-apps/wry#1995), so `zoneAt` hit-tests
 * both candidate units and falls back to panel bounds, and the routing
 * state machine in `createDropRouter` remembers the hovered zone per drag.
 *
 * Note: with the webview debugger (DevTools) docked, Tauri reports even
 * more inaccurate drop positions; the tolerant routing covers it as far as
 * the payload's coordinate space allows.
 */
export function useFileDrop(actions: AppActions): void {
  useEffect(() => {
    if (!isTauri()) return;

    const handleDrop = createDropRouter({
      zoneAt,
      setDropZone: (zone) => useUiStore.getState().setDropZone(zone),
      addDroppedPaths: (paths) => {
        void actions.addDroppedPaths(paths);
      },
      openDroppedFiles: (paths) => {
        void actions.openDroppedFiles(paths);
      },
      onIgnoredDrop: (info) => {
        console.warn(
          "[doceng] ignored OS drop outside the explorer/editor panels",
          info,
        );
      },
    });

    let disposed = false;
    let unlisten: (() => void) | null = null;

    getCurrentWebview()
      .onDragDropEvent((event) => handleDrop(event.payload))
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((error) => {
        // OS drops become inert without the webview event; keep that visible
        // in the console instead of failing silently.
        console.error("[doceng] drag & drop unavailable:", error);
      });

    return () => {
      disposed = true;
      unlisten?.();
      useUiStore.getState().setDropZone(null);
    };
  }, [actions]);
}
