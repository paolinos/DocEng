import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { AppActions } from "./useAppActions";
import { dropPointCandidates, resolveDropZone } from "../lib/drops";
import type { DropBounds, FileDropZone } from "../lib/drops";
import { useUiStore } from "../stores/uiStore";

/**
 * Reads the live panel geometry. The editor must be mounted for any drop to
 * be routable; a collapsed or missing sidebar just shrinks its band.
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
function zoneAt(rawX: number, rawY: number): FileDropZone {
  const bounds = readDropBounds();
  if (!bounds) return null;

  return resolveDropZone(
    dropPointCandidates({ x: rawX, y: rawY }, window.devicePixelRatio),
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
 * drag-drop event, whose position is hit-tested here. Tauri documents that
 * position as physical pixels, but the value varies by platform and version
 * (macOS reports logical points offset by the title-bar inset, see
 * tauri-apps/wry#1995), so routing is tolerant: both candidate units are
 * hit-tested, panel bounds are a fallback for off-viewport positions, and
 * the zone remembered from the last drag-over acts as the final fallback.
 *
 * Note: with the webview debugger (DevTools) docked, Tauri reports even
 * more inaccurate drop positions; the tolerant routing covers it as far as
 * the payload's coordinate space allows.
 */
export function useFileDrop(actions: AppActions): void {
  useEffect(() => {
    if (!isTauri()) return;

    const setDropZone = (zone: FileDropZone) =>
      useUiStore.getState().setDropZone(zone);

    let disposed = false;
    let unlisten: (() => void) | null = null;
    let lastZone: FileDropZone = null;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        const drag = event.payload;

        if (drag.type === "leave") {
          lastZone = null;
          setDropZone(null);
          return;
        }

        const zone = zoneAt(drag.position.x, drag.position.y);

        if (drag.type === "enter" || drag.type === "over") {
          lastZone = zone;
          setDropZone(zone);
          return;
        }

        setDropZone(null);

        // The position of the drop event itself is the least reliable one
        // (its payload can even carry the last known over position on some
        // platforms); fall back to the panel the drag hovered just before.
        const target = zone ?? lastZone;
        lastZone = null;

        if (target === "sidebar") {
          void actions.addDroppedPaths(drag.paths);
        } else if (target === "editor") {
          void actions.openDroppedFiles(drag.paths);
        } else if (drag.paths.length > 0) {
          console.warn(
            "[doceng] ignored OS drop outside the explorer/editor panels",
            { position: drag.position, files: drag.paths.length },
          );
        }
      })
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
      setDropZone(null);
    };
  }, [actions]);
}
