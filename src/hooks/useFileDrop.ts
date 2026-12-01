import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { AppActions } from "./useAppActions";
import { dropZoneForElement } from "../lib/drops";
import type { FileDropZone } from "../lib/drops";
import { useUiStore } from "../stores/uiStore";

/**
 * Maps a viewport coordinate to the panel that should receive the drop.
 * Anything outside the explorer and editor (menu bar, status bar, resize
 * handle, dialogs) is ignored.
 */
function zoneAt(clientX: number, clientY: number): FileDropZone {
  return dropZoneForElement(document.elementFromPoint(clientX, clientY));
}

/**
 * Routes native OS file drops (drag & drop from the system file manager) to
 * the explorer or the editor panel based on where the pointer was released.
 *
 * With `dragDropEnabled` (the Tauri default) the webview does not receive
 * DOM drag events for external files; paths arrive through the webview's
 * drag-drop event with a physical-pixel position, so the target panel is
 * resolved by hit-testing at that position.
 */
export function useFileDrop(actions: AppActions): void {
  useEffect(() => {
    if (!isTauri()) return;

    const setDropZone = (zone: FileDropZone) =>
      useUiStore.getState().setDropZone(zone);

    let disposed = false;
    let unlisten: (() => void) | null = null;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        const drag = event.payload;

        if (drag.type === "leave") {
          setDropZone(null);
          return;
        }

        // Positions are physical pixels relative to the webview origin;
        // elementFromPoint works in CSS pixels. Note: with the webview
        // debugger (DevTools) open, Tauri reports inaccurate drop positions.
        const x = drag.position.x / window.devicePixelRatio;
        const y = drag.position.y / window.devicePixelRatio;

        if (drag.type === "enter" || drag.type === "over") {
          setDropZone(zoneAt(x, y));
          return;
        }

        setDropZone(null);

        const zone = zoneAt(x, y);
        if (zone === "sidebar") {
          void actions.addDroppedPaths(drag.paths);
        } else if (zone === "editor") {
          void actions.openDroppedFiles(drag.paths);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // Without a usable webview event the panels simply ignore drops.
      });

    return () => {
      disposed = true;
      unlisten?.();
      setDropZone(null);
    };
  }, [actions]);
}
