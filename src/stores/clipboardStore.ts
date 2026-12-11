import { create } from "zustand";

export type ClipboardMode = "copy" | "cut";

export interface ClipboardEntry {
  path: string;
  name: string;
  isDir: boolean;
  mode: ClipboardMode;
}

export interface TreeSelection {
  path: string;
  name: string;
  isDir: boolean;
}

interface ClipboardState {
  /** The single entry staged for copy/paste in the explorer. */
  clipboard: ClipboardEntry | null;
  /** Last clicked tree row; paste targets its folder. */
  selection: TreeSelection | null;
  setClipboard: (entry: ClipboardEntry | null) => void;
  setSelection: (selection: TreeSelection | null) => void;
  reset: () => void;
}

export const useClipboardStore = create<ClipboardState>((set) => ({
  clipboard: null,
  selection: null,

  setClipboard: (entry) => set({ clipboard: entry }),
  setSelection: (selection) => set({ selection }),
  reset: () => set({ clipboard: null, selection: null }),
}));

/** Folder that a paste into the given selection should target. */
export function pasteTargetFor(
  selection: TreeSelection | null,
): string | null {
  if (!selection) return null;
  if (selection.isDir) return selection.path;

  const index = Math.max(
    selection.path.lastIndexOf("/"),
    selection.path.lastIndexOf("\\"),
  );
  return index > 0 ? selection.path.slice(0, index) : null;
}
