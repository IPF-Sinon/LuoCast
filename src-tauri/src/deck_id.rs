//! Stable identities for opened files, and the on-disk cache they are filed under.
//!
//! This lived in convert.rs, which was deleted along with the LibreOffice pipeline. The
//! two pieces here are the ones that pipeline did not own: a deck's id, which keys its
//! annotation file, and the cache layout, which the settings screen reports on.
//!
//! Getting the id wrong is not a visible bug, it is a silent one: ink is written under
//! one name and looked up under another, so every annotation the user drew disappears on
//! the next launch. That is why this module exists on its own rather than being folded
//! into paths.rs, and why its tests came with it.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use sha2::{Digest, Sha256};

/// Lower-case hex of a digest.
fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// Identity of a source file on disk.
///
/// The mtime is rounded to whole milliseconds because that is the resolution the
/// filesystems actually report; comparing raw floats would give a deck a new id
/// after a round trip through JSON.
pub struct SourceKey<'a> {
    pub path: &'a str,
    pub bytes: u64,
    pub mtime_ms: f64,
}

/// A stable id for a source file.
///
/// Ink files are stored under this id, so it must not change between sessions for an
/// unchanged file: the path, the size, and the mtime are hashed together, and the
/// first twelve hex digits are kept, exactly like the Electron build.
pub fn deck_id_for(source: &SourceKey<'_>) -> String {
    let mut hasher = Sha256::new();
    hasher.update(source.path.as_bytes());
    hasher.update(b"|");
    hasher.update(source.bytes.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update((source.mtime_ms.round() as i64).to_string().as_bytes());
    hex_lower(&hasher.finalize())[..12].to_string()
}

/// Where a deck's cached artefacts live.
pub fn cache_dir_for(cache_root: &Path, deck_id: &str) -> PathBuf {
    cache_root.join(deck_id)
}

/// Path of the cached PDF for a deck.
pub fn pdf_path_for(cache_root: &Path, deck_id: &str) -> PathBuf {
    cache_dir_for(cache_root, deck_id).join("deck.pdf")
}

/// Total size of a directory tree, following no links.
fn tree_bytes(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => total += tree_bytes(&path),
            Ok(_) => total += std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            Err(_) => {}
        }
    }
    total
}

/// Cache size in bytes, for the settings screen.
pub fn cache_bytes(cache_root: &Path) -> u64 {
    tree_bytes(cache_root)
}

/// Empty the cache directory.
///
/// Every entry is a cached deck, so removing them all is the operation the settings
/// screen offers. A failure part-way is reported rather than swallowed: a half-cleared
/// cache that claims to be empty is worse than one that says it failed.
pub fn clear_cache_dir(cache_root: &Path) -> Result<(), String> {
    if !cache_root.is_dir() {
        return Ok(());
    }
    let entries =
        std::fs::read_dir(cache_root).map_err(|err| format!("无法读取缓存目录：{err}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let removed = if path.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
        removed.map_err(|err| format!("无法清空缓存：{err}"))?;
    }
    // The records the native renderer holds point at parts inside the archives it was
    // given, not at the cache, so only the cache directory itself is affected here.
    crate::logln!("[cache] cleared");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(path: &str, bytes: u64, mtime_ms: f64) -> SourceKey<'_> {
        SourceKey {
            path,
            bytes,
            mtime_ms,
        }
    }

    #[test]
    fn the_same_source_keeps_the_same_id() {
        // Ink is filed under this id, so it must survive a restart unchanged.
        let first = deck_id_for(&key("C:\\decks\\a.ppt", 1024, 1_700_000_000_123.0));
        let second = deck_id_for(&key("C:\\decks\\a.ppt", 1024, 1_700_000_000_123.0));
        assert_eq!(first, second);
        assert_eq!(first.len(), 12);
    }

    #[test]
    fn a_touched_file_gets_a_new_id() {
        let before = deck_id_for(&key("C:\\decks\\a.ppt", 1024, 1_700_000_000_000.0));
        let after = deck_id_for(&key("C:\\decks\\a.ppt", 1024, 1_700_000_001_000.0));
        assert_ne!(before, after);
    }

    #[test]
    fn an_edited_file_gets_a_new_id() {
        let before = deck_id_for(&key("C:\\decks\\a.ppt", 1024, 1_700_000_000_000.0));
        let after = deck_id_for(&key("C:\\decks\\a.ppt", 2048, 1_700_000_000_000.0));
        assert_ne!(before, after);
    }

    #[test]
    fn a_different_file_gets_a_different_id() {
        let first = deck_id_for(&key("C:\\decks\\a.ppt", 1024, 1.0));
        let second = deck_id_for(&key("C:\\decks\\b.ppt", 1024, 1.0));
        assert_ne!(first, second);
    }

    #[test]
    fn a_sub_millisecond_mtime_does_not_change_the_id() {
        // The mtime travels through JSON as a float, so it is compared rounded.
        let first = deck_id_for(&key("C:\\a.ppt", 10, 1_700_000_000_000.0));
        let second = deck_id_for(&key("C:\\a.ppt", 10, 1_700_000_000_000.4));
        assert_eq!(first, second);
    }

    #[test]
    fn the_cache_layout_is_deck_id_then_deck_pdf() {
        let root = Path::new("C:\\cache");
        assert_eq!(
            cache_dir_for(root, "abc123"),
            Path::new("C:\\cache").join("abc123")
        );
        assert_eq!(
            pdf_path_for(root, "abc123"),
            Path::new("C:\\cache").join("abc123").join("deck.pdf")
        );
    }

    #[test]
    fn the_cache_size_walks_nested_entries() {
        let root = tempfile::tempdir().unwrap();
        let nested = root.path().join("abc").join("inner");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("deck.pdf"), vec![0u8; 1000]).unwrap();
        std::fs::write(root.path().join("abc").join("meta.json"), vec![0u8; 24]).unwrap();
        assert_eq!(tree_bytes(root.path()), 1024);
        assert_eq!(tree_bytes(&root.path().join("nope")), 0);
    }
}
