import { invoke } from "@tauri-apps/api/core";

/**
 * Rust-side path metadata. Field names are camelCased by serde.
 */
export interface PathInfo {
  path: string;
  name: string;
  isDir: boolean;
  isFile: boolean;
  isSymlink: boolean;
  size: number;
  modifiedMs: number | null;
  extension: string | null;
}

export interface TextFileInfo {
  path: string;
  content: string;
  size: number;
  modifiedMs: number | null;
}

export interface WriteTextResult {
  path: string;
  size: number;
  modifiedMs: number | null;
}

export interface ImageFileInfo {
  path: string;
  mimeType: string;
  dataUrl: string;
  size: number;
  modifiedMs: number | null;
}

export interface NewFileAuthorization {
  path: string;
  added: boolean;
}

export interface SearchHit {
  /** Absolute path of the matching file. */
  path: string;
  name: string;
  /** 1-based line number. */
  line: number;
  /** 1-based UTF-8 byte column within the line. */
  column: number;
  /** Matching line, or a bounded window around the match. */
  text: string;
  before: string;
  match: string;
  after: string;
}

export interface SearchInProjectResponse {
  totalMatches: number;
  results: SearchHit[];
  truncated: boolean;
  filesSearched: number;
}

export interface AppError {
  code: string;
  message: string;
  path?: string;
}

export type EntryCollision = "fail" | "replace" | "rename";

export function isAppError(error: unknown): error is AppError {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "message" in error &&
    typeof (error as AppError).message === "string"
  );
}

export function errorMessage(error: unknown): string {
  if (isAppError(error)) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

export const fileSystem = {
  /**
   * Registers the project's folders/files as the only paths the Rust side is
   * allowed to read or write. Returns the canonical form of each root.
   */
  setProjectRoots(paths: string[]): Promise<string[]> {
    return invoke<string[]>("set_project_roots", { paths });
  },

  /**
   * Authorizes an exact save target that may not exist yet. Used when an
   * untitled document is saved for the first time.
   */
  authorizeNewFile(path: string): Promise<NewFileAuthorization> {
    return invoke<NewFileAuthorization>("authorize_new_file", { path });
  },

  listDirectory(path: string): Promise<PathInfo[]> {
    return invoke<PathInfo[]>("list_directory", { path });
  },

  statPath(path: string): Promise<PathInfo> {
    return invoke<PathInfo>("stat_path", { path });
  },

  renameEntry(path: string, newName: string): Promise<string> {
    return invoke<string>("rename_entry", { path, newName });
  },

  /**
   * Copies/moves an entry into an existing target folder. `collision` decides
   * what happens on a name clash: "fail" rejects with an `already_exists`
   * error so the caller can ask the user for Replace/Keep both.
   */
  copyEntry(
    source: string,
    targetDir: string,
    collision: EntryCollision,
  ): Promise<PathInfo> {
    return invoke<PathInfo>("copy_entry", { source, targetDir, collision });
  },

  moveEntry(
    source: string,
    targetDir: string,
    collision: EntryCollision,
  ): Promise<PathInfo> {
    return invoke<PathInfo>("move_entry", { source, targetDir, collision });
  },

  trashEntry(path: string): Promise<void> {
    return invoke<void>("trash_entry", { path });
  },

  readTextFile(path: string): Promise<TextFileInfo> {
    return invoke<TextFileInfo>("read_text_file", { path });
  },

  /**
   * Searches every authorized project root for a literal, case-insensitive
   * substring. The frontend only sends the query; Rust snapshots the roots.
   */
  searchInProject(query: string): Promise<SearchInProjectResponse> {
    return invoke<SearchInProjectResponse>("search_in_project", { query });
  },

  /**
   * Reads PNG/JPEG/WebP bytes as a base64 data URL. Images are preview-only;
   * the payload is never written to the session database.
   */
  readImageFile(path: string): Promise<ImageFileInfo> {
    return invoke<ImageFileInfo>("read_image_file", { path });
  },

  writeTextFile(
    path: string,
    content: string,
    expectedModifiedMs?: number | null,
  ): Promise<WriteTextResult> {
    return invoke<WriteTextResult>("write_text_file", {
      path,
      content,
      expectedModifiedMs: expectedModifiedMs ?? null,
    });
  },

  createFile(path: string): Promise<PathInfo> {
    return invoke<PathInfo>("create_file", { path });
  },

  createFolder(path: string): Promise<PathInfo> {
    return invoke<PathInfo>("create_folder", { path });
  },

  canonicalizePath(path: string): Promise<string> {
    return invoke<string>("canonicalize_path", { path });
  },
};
