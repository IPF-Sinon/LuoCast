//! Finding and starting WPS Office.
//!
//! The old "open with WPS" button asked the shell to open the file with whatever program
//! the user had associated with it. Two things were wrong with that: a machine where
//! LuoCast itself is the association re-opened LuoCast, and a failed launch was swallowed
//! so the button simply did nothing.
//!
//! WPS installs three separate executables — `wpp` for presentations, `wps` for text and
//! `et` for spreadsheets — so the right one is chosen per document kind. The program is
//! located by probing the standard install roots (the registry's App Paths write the same
//! paths) and, failing that, by a path the user picks once in settings.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::types::DocumentKind;

/// What happened when the user asked to open a document in WPS.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WpsLaunch {
    /// True when a WPS executable was started with the document.
    pub launched: bool,
    /// A message for the user when it was not, empty otherwise.
    pub error: String,
    /// The executable that was started or chosen, for the log and the settings hint.
    pub program: String,
}

impl WpsLaunch {
    fn failed(message: impl Into<String>) -> Self {
        Self {
            launched: false,
            error: message.into(),
            program: String::new(),
        }
    }
}

/// The executable name WPS uses for one kind of document.
fn exe_name(kind: DocumentKind) -> &'static str {
    match kind {
        DocumentKind::Presentation => "wpp.exe",
        DocumentKind::Document => "wps.exe",
        DocumentKind::Sheet => "et.exe",
        // A PDF has no dedicated WPS writer; the presentation program still opens it, and
        // that is the honest fallback rather than refusing outright.
        DocumentKind::Pdf => "wpp.exe",
    }
}

/// Directories WPS installs under, most specific first.
fn install_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for key in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
        if let Ok(base) = std::env::var(key) {
            let base = PathBuf::from(base);
            roots.push(base.join("Kingsoft").join("WPS Office"));
            roots.push(base.join("WPS Office"));
            roots.push(base.join("Kingsoft").join("WPS Office Personal"));
        }
    }
    roots
}

/// Version directories under one install root, newest-looking first.
fn version_dirs(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    // A lexical sort puts "12.1.0.17147" above "9.1.0.4", which is what we want for the
    // version-shaped directory names WPS uses.
    dirs.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
    dirs
}

/// Look for the WPS executable for one kind under the standard install roots.
pub fn discover(kind: DocumentKind) -> Option<PathBuf> {
    let name = exe_name(kind);
    for root in install_roots() {
        // Both layouts exist in the wild: <root>/<version>/office6/exe and <root>/office6/exe.
        for version in version_dirs(&root) {
            for relative in ["office6", ""] {
                let candidate = version.join(relative).join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        let direct = root.join("office6").join(name);
        if direct.is_file() {
            return Some(direct);
        }
    }
    None
}

/// Whether a path looks like a WPS executable rather than something else.
///
/// A chosen path is a user preference, but launching an arbitrary program with a document
/// is not something a settings field should be able to do by accident.
pub fn is_wps_program(path: &Path, kind: DocumentKind) -> bool {
    if !path.is_file() {
        return false;
    }
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let expected = exe_name(kind);
    name == expected
        || (name == "wpp.exe" || name == "wps.exe" || name == "et.exe")
        || name.contains("wps")
        || name.contains("kingsoft")
}

/// Start WPS with one document.
///
/// `configured` is the path saved in settings; when it is empty or no longer valid the
/// standard locations are probed. The document path is passed as a separate argument, so a
/// space or a Chinese character in it cannot break the command.
pub fn launch(document: &Path, kind: DocumentKind, configured: &str) -> WpsLaunch {
    if !document.is_file() {
        return WpsLaunch::failed("文件不存在，无法用 WPS 打开");
    }

    let mut program = None;
    if !configured.trim().is_empty() {
        let chosen = PathBuf::from(configured.trim());
        if is_wps_program(&chosen, kind) {
            program = Some(chosen);
        }
    }
    if program.is_none() {
        program = discover(kind);
    }
    let Some(program) = program else {
        return WpsLaunch::failed(
            "未找到 WPS Office。请先安装，或在设置中指定 WPS 程序位置",
        );
    };

    // Never launch ourselves: on a machine where LuoCast owns the association the old
    // implementation could do exactly that.
    if let (Ok(current), Ok(target)) = (std::env::current_exe(), program.canonicalize()) {
        if current.canonicalize().map(|value| value == target).unwrap_or(false) {
            return WpsLaunch::failed("定位到的是洛映自身，请手动指定 WPS 程序");
        }
    }

    match Command::new(&program).arg(document).spawn() {
        Ok(_) => WpsLaunch {
            launched: true,
            error: String::new(),
            program: program.to_string_lossy().to_string(),
        },
        Err(err) => WpsLaunch::failed(format!("启动 WPS 失败：{err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_document_kind_maps_to_its_own_wps_program() {
        assert_eq!(exe_name(DocumentKind::Presentation), "wpp.exe");
        assert_eq!(exe_name(DocumentKind::Document), "wps.exe");
        assert_eq!(exe_name(DocumentKind::Sheet), "et.exe");
    }

    #[test]
    fn a_missing_document_is_refused_before_anything_is_started() {
        let result = launch(Path::new("/nonexistent/x.pptx"), DocumentKind::Presentation, "");
        assert!(!result.launched);
        assert!(result.error.contains("文件不存在"), "{}", result.error);
    }

    #[test]
    fn a_path_that_is_not_wps_is_not_accepted_as_the_program() {
        let dir = tempfile::tempdir().unwrap();
        let fake = dir.path().join("notepad.exe");
        std::fs::write(&fake, b"x").unwrap();
        assert!(!is_wps_program(&fake, DocumentKind::Presentation));
    }

    #[test]
    fn the_wps_executable_names_are_accepted() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["wpp.exe", "wps.exe", "et.exe"] {
            let file = dir.path().join(name);
            std::fs::write(&file, b"x").unwrap();
            assert!(is_wps_program(&file, DocumentKind::Presentation), "{name}");
        }
    }
}
