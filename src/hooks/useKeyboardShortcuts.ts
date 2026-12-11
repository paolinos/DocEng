import { useEffect } from "react";
import type { AppActions } from "./useAppActions";
import { useSearchStore } from "../stores/searchStore";
import {
  pasteTargetFor,
  useClipboardStore,
} from "../stores/clipboardStore";

function inSidebar(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest(".sidebar") !== null
  );
}

function inEditor(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".editor") !== null;
}

function inTextControl(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("input, textarea, select") !== null
  );
}

/**
 * Global keyboard shortcuts. Menu shortcuts are kept in sync with MenuBar.
 *
 * The explorer keeps an "engagement" flag: it turns on when the user clicks
 * a file or folder in the sidebar and off when the user actually works in the
 * editor (pointer-down inside it, or any keydown there). Programmatic focus
 * changes — opening a file moves the caret into the CodeMirror view — do not
 * disengage, so click-file -> Ctrl+C/Ctrl+V keeps working at the file level.
 * While engaged, Ctrl/Cmd+C/X/V operate on the explorer selection instead of
 * the clipboard of the text under the caret.
 */
export function useKeyboardShortcuts(
  actions: AppActions,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled) return;

    let explorerEngaged = false;

    function onPointerDown(event: globalThis.PointerEvent) {
      const target = event.target;
      if (inSidebar(target)) explorerEngaged = true;
      else if (inEditor(target)) explorerEngaged = false;
    }

    function onKeyDown(event: KeyboardEvent) {
      const target = event.target;
      const combo =
        (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey
          ? event.key.toLowerCase()
          : null;
      const explorerCombo =
        (combo === "c" || combo === "x" || combo === "v") &&
        !inTextControl(target) &&
        (explorerEngaged || inSidebar(target));

      // Any real editing interaction inside the editor hands the clipboard
      // keys back to text operations until the explorer is clicked again.
      if (!explorerCombo && inEditor(target)) {
        explorerEngaged = false;
      }

      if (
        event.key === "Escape" &&
        !inTextControl(target) &&
        (explorerEngaged || inSidebar(target))
      ) {
        const explorer = useClipboardStore.getState();
        if (explorer.clipboard || explorer.selection) {
          explorer.reset();
          return;
        }
      }

      if (event.key === "Escape" && useSearchStore.getState().findOpen) {
        const findTarget = event.target;
        if (
          findTarget instanceof Element &&
          findTarget.closest(".findbar")
        ) {
          return;
        }

        event.preventDefault();
        actions.closeFind();
        document
          .querySelector<HTMLElement>(".code-editor .cm-content")
          ?.focus();
        return;
      }

      if (
        event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        event.code === "KeyN"
      ) {
        event.preventDefault();
        actions.newFile();
        return;
      }

      if (!(event.metaKey || event.ctrlKey)) return;

      if (event.key === "Tab") {
        event.preventDefault();
        actions.cycleTab(event.shiftKey ? -1 : 1);
        return;
      }

      if (explorerCombo && (combo === "c" || combo === "x")) {
        const selected = useClipboardStore.getState().selection;
        if (selected) {
          event.preventDefault();
          if (combo === "c") {
            actions.copyPath(selected);
          } else {
            actions.cutPath(selected);
          }
          return;
        }
      }

      if (explorerCombo && combo === "v") {
        const explorer = useClipboardStore.getState();
        const pasteTarget = pasteTargetFor(explorer.selection);
        if (explorer.clipboard && pasteTarget !== null) {
          event.preventDefault();
          void actions.pasteInto(pasteTarget);
          return;
        }
      }

      switch (event.key.toLowerCase()) {
        case "f":
          event.preventDefault();
          if (event.shiftKey) {
            actions.openProjectSearch();
          } else {
            actions.openFind();
          }
          break;
        case "s":
          event.preventDefault();
          if (event.shiftKey) {
            actions.saveProject();
          } else {
            actions.saveFile();
          }
          break;
        case "w":
          event.preventDefault();
          void actions.closeFile();
          break;
        case "n":
          event.preventDefault();
          if (event.shiftKey) {
            actions.newProject();
          } else {
            actions.newFile();
          }
          break;
        case "o":
          event.preventDefault();
          actions.openProject();
          break;
        case "b":
          event.preventDefault();
          actions.toggleSidebar();
          break;
        case "1":
          event.preventDefault();
          actions.setViewMode("edit");
          break;
        case "2":
          event.preventDefault();
          actions.setViewMode("split");
          break;
        case "3":
          event.preventDefault();
          actions.setViewMode("preview");
          break;
      }
    }

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [actions, enabled]);
}
