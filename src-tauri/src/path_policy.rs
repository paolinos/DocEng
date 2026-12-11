use crate::error::{AppError, AppResult};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

/// What to do when the destination already contains an item with the same
/// name. `Fail` lets the frontend show its Replace / Keep both / Cancel
/// dialog and retry with an explicit choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Collision {
    Fail,
    Replace,
    Rename,
}

impl Collision {
    /// Parses the command argument; unknown values fall back to `Fail` so a
    /// malformed caller can never overwrite silently.
    pub fn parse(value: &str) -> Self {
        match value {
            "replace" => Collision::Replace,
            "rename" => Collision::Rename,
            _ => Collision::Fail,
        }
    }
}

/// Holds the canonical paths authorized by the currently open project.
///
/// The frontend calls `set_project_roots` whenever the project's folders or
/// files change, so every read/write command works against the same allowlist.
#[derive(Default)]
pub struct PathPolicy {
    roots: RwLock<Vec<PathBuf>>,
}

impl PathPolicy {
    /// Replaces the authorized roots. Called while opening a project and after
    /// adding a path. Passing an empty list clears authorization.
    pub fn set_roots<I>(&self, roots: I) -> AppResult<Vec<PathBuf>>
    where
        I: IntoIterator<Item = PathBuf>,
    {
        let mut canonical_roots = Vec::new();

        for root in roots {
            if !root.is_absolute() {
                return Err(AppError::new(
                    "invalid_input",
                    "Project paths must be absolute.",
                )
                .with_path(root.display().to_string()));
            }

            let canonical = root
                .canonicalize()
                .map_err(|error| AppError::io(&root, error))?;

            if !canonical.exists() {
                return Err(AppError::new("not_found", "Project path does not exist.")
                    .with_path(canonical.display().to_string()));
            }

            if !canonical_roots.contains(&canonical) {
                canonical_roots.push(canonical);
            }
        }

        let mut guard = self
            .roots
            .write()
            .map_err(|_| AppError::internal("Path policy lock is poisoned."))?;
        *guard = canonical_roots.clone();

        Ok(canonical_roots)
    }

    #[allow(dead_code)]
    pub fn roots(&self) -> Vec<PathBuf> {
        self.roots
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    /// Canonicalizes `path` and verifies that it lives inside one of the
    /// project roots. New files are checked through their canonical parent.
    pub fn allow(&self, path: &Path) -> AppResult<PathBuf> {
        if !path.is_absolute() {
            return Err(AppError::new("invalid_input", "Path must be absolute.")
                .with_path(path.display().to_string()));
        }

        let canonical = canonicalize_target(path)?;

        let roots = self
            .roots
            .read()
            .map_err(|_| AppError::internal("Path policy lock is poisoned."))?;

        if roots.is_empty() {
            return Err(AppError::new(
                "not_allowed",
                "No project paths are authorized yet. Open a project first.",
            )
            .with_path(canonical.display().to_string()));
        }

        if roots.iter().any(|root| canonical.starts_with(root)) {
            Ok(canonical)
        } else {
            Err(AppError::new(
                "not_allowed",
                "Path is outside the folders and files of the open project.",
            )
            .with_path(canonical.display().to_string()))
        }
    }

    /// Renames an authorized entry inside its current directory and updates any
    /// affected project roots while holding the authorization lock.
    pub fn rename_entry(&self, path: &Path, new_name: &str) -> AppResult<PathBuf> {
        use std::path::Component;

        let mut components = Path::new(new_name).components();
        if new_name.trim().is_empty()
            || !matches!(components.next(), Some(Component::Normal(_)))
            || components.next().is_some()
        {
            return Err(AppError::new("invalid_input", "Enter a valid name without a path."));
        }

        let source = self.authorized_entry(path)?;
        let parent = source.parent().ok_or_else(|| {
            AppError::new("invalid_input", "Source has no parent directory.")
                .with_path(source.display().to_string())
        })?;
        let destination = parent.join(new_name);
        if destination == source {
            return Ok(source);
        }
        if std::fs::symlink_metadata(&destination).is_ok() {
            return Err(AppError::new("already_exists", "An item with that name already exists.")
                .with_path(destination.display().to_string()));
        }

        std::fs::rename(&source, &destination)
            .map_err(|error| AppError::io(&source, error))?;

        let mut roots = self
            .roots
            .write()
            .map_err(|_| AppError::internal("Path policy lock is poisoned."))?;
        for root in roots.iter_mut() {
            if let Ok(relative) = root.strip_prefix(&source) {
                *root = destination.join(relative);
            }
        }

        Ok(destination)
    }

    /// Moves an authorized entry to the operating system trash and removes
    /// project roots that point into the trashed entry.
    pub fn trash_entry(&self, path: &Path) -> AppResult<()> {
        let canonical = self.authorized_entry(path)?;
        trash::delete(&canonical).map_err(|error| {
            AppError::new("trash_failed", error.to_string())
                .with_path(canonical.display().to_string())
        })?;

        let mut roots = self
            .roots
            .write()
            .map_err(|_| AppError::internal("Path policy lock is poisoned."))?;
        roots.retain(|root| !root.starts_with(&canonical));
        Ok(())
    }

    /// Copies an authorized entry into `target_dir`, applying the collision
    /// policy. Returns the destination path.
    pub fn copy_entry(
        &self,
        source: &Path,
        target_dir: &Path,
        collision: Collision,
    ) -> AppResult<PathBuf> {
        let source = self.authorized_entry(source)?;
        let destination_dir = self.destination_dir(target_dir)?;
        let file_name = source.file_name().ok_or_else(|| {
            AppError::new("invalid_input", "Source has no file name.")
                .with_path(source.display().to_string())
        })?;
        let destination = self.plan_destination(&destination_dir, file_name, collision)?;

        copy_recursive(&source, &destination)?;
        Ok(destination)
    }

    /// Moves an authorized entry into `target_dir`, keeping project roots
    /// that point into the moved entry pointed at the new location.
    pub fn move_entry(
        &self,
        source: &Path,
        target_dir: &Path,
        collision: Collision,
    ) -> AppResult<PathBuf> {
        let source = self.authorized_entry(source)?;
        let destination_dir = self.destination_dir(target_dir)?;
        let file_name = source.file_name().ok_or_else(|| {
            AppError::new("invalid_input", "Source has no file name.")
                .with_path(source.display().to_string())
        })?;

        // Dropping an entry back into its own parent is a no-op.
        if destination_dir.join(file_name) == source {
            return Ok(source);
        }

        // A folder cannot be moved into itself or one of its descendants.
        if destination_dir == source || destination_dir.starts_with(&source) {
            return Err(AppError::new(
                "invalid_input",
                "Cannot move a folder into itself.",
            )
            .with_path(source.display().to_string()));
        }

        let destination = self.plan_destination(&destination_dir, file_name, collision)?;

        if std::fs::rename(&source, &destination).is_err() {
            // Cross-device moves (and a few platform edge cases) fall back to
            // a copy followed by deleting the source.
            copy_recursive(&source, &destination)?;
            let metadata = std::fs::symlink_metadata(&source)
                .map_err(|error| AppError::io(&source, error))?;
            if metadata.is_dir() {
                std::fs::remove_dir_all(&source)
                    .map_err(|error| AppError::io(&source, error))?;
            } else {
                std::fs::remove_file(&source)
                    .map_err(|error| AppError::io(&source, error))?;
            }
        }

        let mut roots = self
            .roots
            .write()
            .map_err(|_| AppError::internal("Path policy lock is poisoned."))?;
        for root in roots.iter_mut() {
            if let Ok(relative) = root.strip_prefix(&source) {
                *root = destination.join(relative);
            }
        }

        Ok(destination)
    }

    /// Canonicalizes and authorizes a destination folder that must exist.
    fn destination_dir(&self, target: &Path) -> AppResult<PathBuf> {
        let canonical = self.allow(target)?;
        if !canonical.is_dir() {
            return Err(AppError::new(
                "not_a_directory",
                "Target is not a directory.",
            )
            .with_path(canonical.display().to_string()));
        }
        Ok(canonical)
    }

    fn plan_destination(
        &self,
        dir: &Path,
        file_name: &OsStr,
        collision: Collision,
    ) -> AppResult<PathBuf> {
        let destination = dir.join(file_name);
        if !path_exists(&destination) {
            return Ok(destination);
        }

        match collision {
            Collision::Fail => Err(AppError::new(
                "already_exists",
                "An item with that name already exists in the target folder.",
            )
            .with_path(destination.display().to_string())),
            Collision::Replace => {
                remove_existing(&destination)?;
                Ok(destination)
            }
            Collision::Rename => Ok(unique_copy_name(dir, file_name)),
        }
    }

    /// Canonicalizes the parent without following the entry itself and verifies
    /// that it remains within one of the configured project roots.
    fn authorized_entry(&self, path: &Path) -> AppResult<PathBuf> {
        if !path.is_absolute() {
            return Err(AppError::new("invalid_input", "Path must be absolute.")
                .with_path(path.display().to_string()));
        }

        let file_name = path.file_name().ok_or_else(|| {
            AppError::new("invalid_input", "Path has no file name.")
                .with_path(path.display().to_string())
        })?;
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .ok_or_else(|| {
                AppError::new("invalid_input", "Path has no parent directory.")
                    .with_path(path.display().to_string())
            })?
            .canonicalize()
            .map_err(|error| AppError::io(path, error))?;
        let canonical = parent.join(file_name);
        if std::fs::symlink_metadata(&canonical).is_err() {
            return Err(AppError::new("not_found", "Path does not exist.")
                .with_path(canonical.display().to_string()));
        }

        let roots = self
            .roots
            .read()
            .map_err(|_| AppError::internal("Path policy lock is poisoned."))?;
        if roots.iter().any(|root| canonical.starts_with(root)) {
            Ok(canonical)
        } else {
            Err(AppError::new(
                "not_allowed",
                "Path is outside the folders and files of the open project.",
            )
            .with_path(canonical.display().to_string()))
        }
    }

    /// Authorizes an exact save target that may not exist yet.
    ///
    /// If the target is already inside a project root, it is covered by the
    /// existing authorization. Otherwise the canonical file path itself is
    /// added as a least-privilege root. Returns the canonical path and whether
    /// a new exact-file root had to be added.
    pub fn allow_new_file(&self, path: &Path) -> AppResult<(PathBuf, bool)> {
        if !path.is_absolute() {
            return Err(AppError::new("invalid_input", "Path must be absolute.")
                .with_path(path.display().to_string()));
        }

        let canonical = canonicalize_target(path)?;

        if canonical.is_dir() {
            return Err(
                AppError::new("not_a_file", "Save target is a directory.")
                    .with_path(canonical.display().to_string()),
            );
        }

        let mut roots = self
            .roots
            .write()
            .map_err(|_| AppError::internal("Path policy lock is poisoned."))?;

        let covered = roots.iter().any(|root| canonical.starts_with(root));

        if !covered {
            roots.push(canonical.clone());
        }

        Ok((canonical, !covered))
    }
}

fn path_exists(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

fn remove_existing(path: &Path) -> AppResult<()> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(_) => return Ok(()),
    };

    let result = if metadata.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    };
    result.map_err(|error| AppError::io(path, error))
}

/// Finder-style collision names: `note.md` -> `note copy.md` -> `note copy 2.md`.
fn unique_copy_name(dir: &Path, file_name: &OsStr) -> PathBuf {
    let name = file_name.to_string_lossy().into_owned();
    let split = name.rfind('.').filter(|index| *index > 0);
    let (stem, extension) = match split {
        Some(index) => (name[..index].to_string(), name[index..].to_string()),
        None => (name.clone(), String::new()),
    };

    let mut candidate = dir.join(format!("{stem} copy{extension}"));
    let mut counter = 2;
    while path_exists(&candidate) {
        candidate = dir.join(format!("{stem} copy {counter}{extension}"));
        counter += 1;
    }
    candidate
}

fn copy_recursive(source: &Path, destination: &Path) -> AppResult<()> {
    let metadata =
        std::fs::symlink_metadata(source).map_err(|error| AppError::io(source, error))?;

    if metadata.file_type().is_symlink() {
        return Err(AppError::new(
            "invalid_input",
            "Symbolic links cannot be copied or moved.",
        )
        .with_path(source.display().to_string()));
    }

    if metadata.is_file() {
        std::fs::copy(source, destination)
            .map_err(|error| AppError::io(destination, error))?;
        return Ok(());
    }

    if !metadata.is_dir() {
        return Err(AppError::new(
            "invalid_input",
            "Only files and folders can be copied.",
        )
        .with_path(source.display().to_string()));
    }

    std::fs::create_dir_all(destination)
        .map_err(|error| AppError::io(destination, error))?;
    for entry in std::fs::read_dir(source).map_err(|error| AppError::io(source, error))? {
        let entry = entry.map_err(|error| AppError::io(source, error))?;
        let entry_type = entry
            .file_type()
            .map_err(|error| AppError::io(&entry.path(), error))?;

        // Symlinks inside a copied folder are skipped rather than reproduced,
        // so a copy can never pull in data from outside the project.
        if entry_type.is_symlink() {
            continue;
        }

        let child_destination = destination.join(entry.file_name());
        if entry_type.is_dir() {
            copy_recursive(&entry.path(), &child_destination)?;
        } else if entry_type.is_file() {
            std::fs::copy(entry.path(), &child_destination)
                .map_err(|error| AppError::io(&child_destination, error))?;
        }
    }

    Ok(())
}

fn canonicalize_target(path: &Path) -> AppResult<PathBuf> {
    if path.exists() {
        return path
            .canonicalize()
            .map_err(|error| AppError::io(path, error));
    }

    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or_else(|| {
            AppError::new("invalid_input", "Path has no parent directory.")
                .with_path(path.display().to_string())
        })?;

    let file_name = path.file_name().ok_or_else(|| {
        AppError::new("invalid_input", "Path has no file name.")
            .with_path(path.display().to_string())
    })?;

    let canonical_parent = parent
        .canonicalize()
        .map_err(|error| AppError::io(parent, error))?;

    Ok(canonical_parent.join(file_name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn allows_paths_inside_a_root() {
        let dir = tempdir().expect("temp dir");
        let file = dir.path().join("note.md");
        std::fs::write(&file, "hello").expect("write fixture");

        let policy = PathPolicy::default();
        policy
            .set_roots([dir.path().to_path_buf()])
            .expect("set roots");

        let allowed = policy.allow(&file).expect("file should be allowed");
        assert_eq!(allowed, file.canonicalize().expect("canonical file"));
    }

    #[test]
    fn allows_new_files_through_their_parent() {
        let dir = tempdir().expect("temp dir");
        let policy = PathPolicy::default();
        policy
            .set_roots([dir.path().to_path_buf()])
            .expect("set roots");

        let new_file = dir.path().join("draft.md");
        let allowed = policy.allow(&new_file).expect("new file should be allowed");

        // allow() canonicalizes through the parent, so compare against the
        // same shape the policy returns. Raw temp paths differ on systems
        // where the temp dir is reached through a symlink (macOS resolves
        // /var/folders under /private/var).
        let expected = new_file
            .parent()
            .expect("parent")
            .canonicalize()
            .expect("canonical parent")
            .join("draft.md");

        assert_eq!(allowed, expected);
    }

    #[test]
    fn rejects_paths_outside_all_roots() {
        let inside = tempdir().expect("inside temp dir");
        let outside = tempdir().expect("outside temp dir");
        let file = outside.path().join("secret.md");
        std::fs::write(&file, "secret").expect("write fixture");

        let policy = PathPolicy::default();
        policy
            .set_roots([inside.path().to_path_buf()])
            .expect("set roots");

        let error = policy.allow(&file).expect_err("path must be rejected");
        assert_eq!(error.code, "not_allowed");
    }

    #[test]
    fn rejects_relative_paths() {
        let policy = PathPolicy::default();
        let error = policy
            .allow(Path::new("relative.md"))
            .expect_err("relative path must be rejected");
        assert_eq!(error.code, "invalid_input");
    }

    #[test]
    fn authorizes_a_new_file_inside_an_existing_root() {
        let dir = tempdir().expect("temp dir");
        let policy = PathPolicy::default();
        policy
            .set_roots([dir.path().to_path_buf()])
            .expect("set roots");

        let new_file = dir.path().join("draft.md");
        let (canonical, added) = policy
            .allow_new_file(&new_file)
            .expect("new file should be authorized");

        let expected = new_file
            .parent()
            .expect("parent")
            .canonicalize()
            .expect("canonical parent")
            .join("draft.md");

        assert!(!added);
        assert_eq!(canonical, expected);
        assert!(policy.allow(&new_file).is_ok());
    }

    #[test]
    fn authorizes_a_new_file_outside_roots_by_adding_the_exact_file() {
        let inside = tempdir().expect("inside temp dir");
        let outside = tempdir().expect("outside temp dir");
        let policy = PathPolicy::default();
        policy
            .set_roots([inside.path().to_path_buf()])
            .expect("set roots");

        let new_file = outside.path().join("draft.md");
        let (canonical, added) = policy
            .allow_new_file(&new_file)
            .expect("new file should be authorized");

        let expected = new_file
            .parent()
            .expect("parent")
            .canonicalize()
            .expect("canonical parent")
            .join("draft.md");

        assert!(added);
        assert_eq!(canonical, expected);
        assert!(policy.allow(&new_file).is_ok());
        assert_eq!(policy.roots().len(), 2);
    }

    #[test]
    fn rejects_relative_new_file_paths() {
        let policy = PathPolicy::default();
        let error = policy
            .allow_new_file(Path::new("relative.md"))
            .expect_err("relative path must be rejected");
        assert_eq!(error.code, "invalid_input");
    }

    #[test]
    fn copies_a_file_into_another_folder() {
        let dir = tempdir().expect("temp dir");
        let source_folder = dir.path().join("src");
        let target_folder = dir.path().join("dst");
        std::fs::create_dir_all(&source_folder).expect("create src");
        std::fs::create_dir_all(&target_folder).expect("create dst");
        let file = source_folder.join("note.md");
        std::fs::write(&file, "hello").expect("write fixture");

        let policy = PathPolicy::default();
        policy
            .set_roots([dir.path().to_path_buf()])
            .expect("set roots");

        let destination = policy
            .copy_entry(&file, &target_folder, Collision::Fail)
            .expect("copy entry");

        assert!(destination.ends_with("note.md"));
        assert_eq!(std::fs::read_to_string(&destination).expect("read copy"), "hello");
        assert!(file.exists(), "copy must keep the source");
    }

    #[test]
    fn copy_collisions_fail_replace_and_rename() {
        let dir = tempdir().expect("temp dir");
        let source_folder = dir.path().join("from");
        let target_folder = dir.path().join("into");
        std::fs::create_dir_all(&source_folder).expect("create src");
        std::fs::create_dir_all(&target_folder).expect("create dst");
        std::fs::write(source_folder.join("note.md"), "fresh").expect("write fixture");
        std::fs::write(target_folder.join("note.md"), "stale").expect("write fixture");

        let policy = PathPolicy::default();
        policy
            .set_roots([dir.path().to_path_buf()])
            .expect("set roots");
        let source = source_folder.join("note.md");

        let error = policy
            .copy_entry(&source, &target_folder, Collision::Fail)
            .expect_err("fail collision must error");
        assert_eq!(error.code, "already_exists");

        let renamed = policy
            .copy_entry(&source, &target_folder, Collision::Rename)
            .expect("rename collision");
        assert!(renamed.ends_with("note copy.md"));
        assert_eq!(std::fs::read_to_string(&renamed).expect("read copy"), "fresh");

        let replaced = policy
            .copy_entry(&source, &target_folder, Collision::Replace)
            .expect("replace collision");
        assert!(replaced.ends_with("note.md"));
        assert_eq!(
            std::fs::read_to_string(&replaced).expect("read replaced"),
            "fresh"
        );
    }

    #[test]
    fn move_rewrites_roots_under_the_moved_folder() {
        let dir = tempdir().expect("temp dir");
        let old_folder = dir.path().join("old");
        let new_folder = dir.path().join("new");
        std::fs::create_dir_all(&old_folder).expect("create old");
        std::fs::create_dir_all(&new_folder).expect("create new");
        let file = old_folder.join("note.md");
        std::fs::write(&file, "moved").expect("write fixture");

        // The parent authorizes the destination folder; the moved folder is
        // itself a root whose entry must be rewritten.
        let policy = PathPolicy::default();
        policy
            .set_roots([dir.path().to_path_buf(), old_folder.clone()])
            .expect("set roots");

        let destination = policy
            .move_entry(&old_folder, &new_folder, Collision::Fail)
            .expect("move folder");

        assert!(destination.ends_with("old"));
        assert!(!old_folder.exists());
        assert!(destination.join("note.md").exists());

        let roots = policy.roots();
        assert!(
            roots.iter().any(|root| *root == destination),
            "the moved root must point at its new location"
        );

        // The rewritten root still authorizes the file at its new location.
        assert!(policy.allow(&destination.join("note.md")).is_ok());
    }

    #[test]
    fn refuses_to_move_a_folder_into_itself() {
        let dir = tempdir().expect("temp dir");
        let outer = dir.path().join("outer");
        std::fs::create_dir_all(outer.join("inner")).expect("create dirs");

        let policy = PathPolicy::default();
        policy
            .set_roots([dir.path().to_path_buf()])
            .expect("set roots");

        let error = policy
            .move_entry(&outer, &outer.join("inner"), Collision::Fail)
            .expect_err("self-nested move must be rejected");
        assert_eq!(error.code, "invalid_input");
    }

    #[test]
    fn copy_and_move_reject_unauthorized_sources() {
        let inside = tempdir().expect("inside dir");
        let outside = tempdir().expect("outside dir");
        let file = outside.path().join("secret.md");
        std::fs::write(&file, "secret").expect("write fixture");

        let policy = PathPolicy::default();
        policy
            .set_roots([inside.path().to_path_buf()])
            .expect("set roots");

        assert_eq!(
            policy
                .copy_entry(&file, inside.path(), Collision::Fail)
                .expect_err("must reject")
                .code,
            "not_allowed"
        );
        assert_eq!(
            policy
                .move_entry(&file, inside.path(), Collision::Fail)
                .expect_err("must reject")
                .code,
            "not_allowed"
        );
    }
}
