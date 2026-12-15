//! Where things live on disk.
//!
//! Every path the app writes goes through here, so the layout is one place to read
//! rather than scattered string joins.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::types::{DataMode, DataRootInfo};

/// The folder the portable build keeps everything in, beside the executable.
///
/// Named so a portable install is obvious on a USB stick: the user sees LuoCast.exe and a
/// LuoCastData folder, and knows that deleting the folder resets the app.
pub const PORTABLE_DIR_NAME: &str = "LuoCastData";

/// The app identifier the platform app-data directory is built from.
///
/// Must match "identifier" in tauri.conf.json: it is what app_data_dir resolves to for the
/// install build. The portable build never reads it.
pub const APP_IDENTIFIER: &str = "com.ipf.sinon.pptplayer";

/// Whether this binary is the portable build.
///
/// A compile-time constant, not a runtime check: an environment variable set on a user machine
/// must never move an install build data folder, or make a portable build write into the user
/// profile. Two ways to turn it on, because packaging owns Cargo.toml: a declared cargo feature
/// (add a [features] table with portable = []) or the build-time environment variable
/// LUOCAST_PORTABLE. Both are resolved while compiling, so the shipped binary has one answer.
#[allow(unexpected_cfgs, unknown_lints)]
pub const fn portable_build() -> bool {
    cfg!(feature = "portable") || option_env!("LUOCAST_PORTABLE").is_some()
}

/// The resolved data root, set once before the logger or settings touch the disk.
static RESOLVED_ROOT: Mutex<Option<PathBuf>> = Mutex::new(None);

/// What to tell the renderer about that root.
static RESOLVED_INFO: Mutex<Option<DataRootInfo>> = Mutex::new(None);

/// Root of everything the app owns.
///
/// Always the folder chosen at launch, so a portable build never accidentally writes through
/// the install path. The app-data fallback only runs when nothing was resolved (a unit test, or
/// a caller that somehow outran startup), and mirrors what the install build has always used.
pub fn data_root(app: &AppHandle) -> PathBuf {
    if let Some(path) = RESOLVED_ROOT.lock().ok().and_then(|slot| slot.clone()) {
        return path;
    }
    if portable_build() {
        // A portable build must never fall back to the install profile. If the exe folder is
        // unknown there is no valid portable root; return an empty path so writes fail loudly
        // instead of leaking into the user's install data.
        return exe_dir().map(|dir| dir.join(PORTABLE_DIR_NAME)).unwrap_or_default();
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("ppt-player"))
}

/// The folder containing this executable, or None when the OS cannot say.
pub fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
}

/// Where the portable build keeps WebView2's profile (localStorage, cache, etc).
///
/// None for the install build, which keeps Tauri's normal local-data profile. A portable
/// build stores it beside the executable with the rest of its data, so the two builds never
/// share a WebView profile.
pub fn webview_data_dir() -> Option<PathBuf> {
    if !portable_build() {
        return None;
    }
    let root = RESOLVED_ROOT
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .or_else(|| exe_dir().map(|dir| dir.join(PORTABLE_DIR_NAME)))?;
    Some(root.join("webview"))
}

/// The platform app-data folder the install build uses, computed without an app handle.
///
/// Needed before Tauri exists, both to decide the portable layout and to look for an older
/// install settings when a portable launch is the first one.
pub fn install_app_data_dir() -> Option<PathBuf> {
    dirs::data_dir().map(|dir| dir.join(APP_IDENTIFIER))
}


/// Where a launch should keep its data, decided before anything is read or written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DataRootChoice {
    pub mode: DataMode,
    pub path: PathBuf,
}

/// Decide the data root for a launch.
///
/// A portable build keeps everything beside the executable, so the folder travels with it. An
/// install build keeps the platform app-data directory. A portable build that cannot tell where
/// its own executable is cannot keep data anywhere predictable, so that is an error rather than
/// a silent fallback: pretending would put the user settings somewhere they will never find.
pub fn choose_data_root(
    portable: bool,
    exe_dir: Option<&Path>,
    install_root: &Path,
) -> Result<DataRootChoice, String> {
    if !portable {
        return Ok(DataRootChoice {
            mode: DataMode::Install,
            path: install_root.to_path_buf(),
        });
    }
    let Some(dir) = exe_dir else {
        return Err("无法确定程序所在目录，便携版无法确定数据存放位置".into());
    };
    Ok(DataRootChoice {
        mode: DataMode::Portable,
        path: dir.join(PORTABLE_DIR_NAME),
    })
}

/// Whether a folder can be written to, creating it first if it does not exist.
///
/// A probe file rather than a permission bit: on Windows a read-only attribute, a full disk and
/// a policy restriction all make a folder unusable, and only an actual write tells them apart.
fn is_writable(dir: &Path) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".write-probe");
    let ok = std::fs::write(&probe, b"ok").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

/// Create the data folders for a launch and report what happened.
///
/// Resolved before the logger and settings load, so every later path goes through the one
/// decision made here. A folder that cannot be written gets an explicit error state and is
/// still the resolved root: writes then fail where the user can see them, instead of landing
/// silently in a temp directory nobody will ever look at.
pub fn prepare_data_root(choice: &DataRootChoice) -> DataRootInfo {
    let created = !choice.path.is_dir();
    let mut error = None;
    if let Err(err) = std::fs::create_dir_all(&choice.path) {
        error = Some(format!(
            "无法创建数据目录 {}：{err}。请换一个可写的位置，或改用安装版。",
            choice.path.display()
        ));
    }
    // First run creates the subfolders too, so the first save or conversion never has to.
    for sub in ["config", "cache", "work"] {
        let _ = std::fs::create_dir_all(choice.path.join(sub));
    }
    if error.is_none() && !is_writable(&choice.path) {
        error = Some(format!(
            "程序所在目录不可写：{}。请将程序放到有写入权限的位置，或改用安装版。",
            choice.path.display()
        ));
    }
    // A portable build never imports the install build's settings or annotations: the two
    // profiles are deliberately isolated, and an existing LuoCastData is left untouched.
    let info = DataRootInfo {
        mode: choice.mode,
        path: choice.path.to_string_lossy().to_string(),
        created,
        migrated: false,
        error,
    };
    if let Ok(mut slot) = RESOLVED_ROOT.lock() {
        *slot = Some(choice.path.clone());
    }
    if let Ok(mut slot) = RESOLVED_INFO.lock() {
        *slot = Some(info.clone());
    }
    info
}

/// Resolve and prepare the data root for this process.
///
/// Called from lib.rs before the logger is pointed at a file and before settings are loaded.
pub fn prepare_for_launch() -> DataRootInfo {
    let portable = portable_build();
    let exe_dir = exe_dir();
    if portable {
        match choose_data_root(true, exe_dir.as_deref(), Path::new("")) {
            Ok(choice) => prepare_data_root(&choice),
            Err(message) => {
                // Never fall back to the install profile: a portable launch that cannot find
                // its own folder must say so and stay inert.
                let info = DataRootInfo {
                    mode: DataMode::Portable,
                    path: String::new(),
                    created: false,
                    migrated: false,
                    error: Some(message),
                };
                if let Ok(mut slot) = RESOLVED_INFO.lock() {
                    *slot = Some(info.clone());
                }
                info
            }
        }
    } else {
        let legacy = install_app_data_dir().unwrap_or_else(|| std::env::temp_dir().join("ppt-player"));
        match choose_data_root(false, exe_dir.as_deref(), &legacy) {
            Ok(choice) => prepare_data_root(&choice),
            Err(message) => {
                let info = DataRootInfo {
                    mode: DataMode::Install,
                    path: String::new(),
                    created: false,
                    migrated: false,
                    error: Some(message),
                };
                if let Ok(mut slot) = RESOLVED_INFO.lock() {
                    *slot = Some(info.clone());
                }
                info
            }
        }
    }
}

/// What the renderer should be told about the data root.
pub fn data_root_info(app: &AppHandle) -> DataRootInfo {
    if let Some(info) = RESOLVED_INFO.lock().ok().and_then(|slot| slot.clone()) {
        return info;
    }
    DataRootInfo {
        mode: if portable_build() { DataMode::Portable } else { DataMode::Install },
        path: data_root(app).to_string_lossy().to_string(),
        created: false,
        migrated: false,
        error: None,
    }
}

/// Converted PDFs and their sidecar metadata.
pub fn cache_dir(app: &AppHandle) -> PathBuf {
    data_root(app).join("cache")
}

/// Settings, ink, and logs.
pub fn config_dir(app: &AppHandle) -> PathBuf {
    data_root(app).join("config")
}

/// Where an on-demand engine download is unpacked.
pub fn downloaded_engine_dir(app: &AppHandle) -> PathBuf {
    data_root(app).join("engine").join("lo")
}

/// Scratch space for LibreOffice profiles and in-flight conversions.
pub fn work_dir(app: &AppHandle) -> PathBuf {
    data_root(app).join("work")
}

/// Create a directory, ignoring the error when it already exists.
pub fn ensure_dir(path: &Path) -> std::io::Result<()> {
    if path.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(path)
}

/// Pick the file to open from the command line.
///
/// A deck path arrives either bare or after a flag, and the first existing candidate
/// wins; anything else is ignored rather than treated as an error, because the shell
/// also passes its own switches.
pub fn pending_open_path_from_args(args: Vec<String>) -> Option<String> {
    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        let candidate = Path::new(&arg);
        if candidate.is_file() {
            return Some(arg);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_flags_and_missing_files() {
        let args = vec!["--no-sandbox".to_string(), "/nonexistent/x.pptx".to_string()];
        assert_eq!(pending_open_path_from_args(args), None);
    }

    #[test]
    fn finds_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("deck.pptx");
        std::fs::write(&file, b"x").unwrap();
        let args = vec!["--flag".to_string(), file.to_string_lossy().to_string()];
        assert_eq!(
            pending_open_path_from_args(args),
            Some(file.to_string_lossy().to_string())
        );
    }
    #[test]
    fn a_portable_build_keeps_its_data_beside_the_executable() {
        // The one thing that makes the build portable: the folder travels with the exe, and
        // nothing is read from or written to the user profile.
        let exe = std::path::Path::new("/opt/LuoCast");
        let install = std::path::Path::new("/home/user/AppData/com.ipf.sinon.pptplayer");
        let choice = choose_data_root(true, Some(exe), install).unwrap();
        assert_eq!(choice.mode, crate::types::DataMode::Portable);
        assert_eq!(choice.path, exe.join(PORTABLE_DIR_NAME));
    }

    #[test]
    fn an_install_build_keeps_the_platform_data_directory() {
        let install = std::path::Path::new("/home/user/AppData/com.ipf.sinon.pptplayer");
        let choice = choose_data_root(false, Some(std::path::Path::new("/opt/LuoCast")), install).unwrap();
        assert_eq!(choice.mode, crate::types::DataMode::Install);
        assert_eq!(choice.path, install);
    }

    #[test]
    fn a_portable_build_without_an_exe_directory_is_an_error_not_a_fallback() {
        // Falling back here would put a portable user settings somewhere they will never
        // find; the caller has to surface the failure instead of hiding it.
        let install = std::path::Path::new("/home/user/AppData/com.ipf.sinon.pptplayer");
        assert!(choose_data_root(true, None, install).is_err());
        // An install build needs no exe directory at all.
        assert!(choose_data_root(false, None, install).is_ok());
    }

    #[test]
    fn an_unwritable_portable_root_is_reported_and_kept_as_the_root() {
        // A folder that cannot be created is an explicit error state. The resolved root still
        // points there, so writes fail where the user can see them rather than in a temp dir.
        let dir = tempfile::tempdir().unwrap();
        let blocked = dir.path().join(PORTABLE_DIR_NAME);
        // A regular file where the folder has to go makes create_dir_all fail.
        std::fs::write(&blocked, b"x").unwrap();
        let choice = DataRootChoice {
            mode: crate::types::DataMode::Portable,
            path: blocked.clone(),
        };
        let info = prepare_data_root(&choice);
        assert!(info.error.is_some(), "an unusable folder must report an error");
        assert_eq!(info.mode, crate::types::DataMode::Portable);
        assert_eq!(info.path, blocked.to_string_lossy().to_string());
    }

    #[test]
    fn a_fresh_portable_root_does_not_copy_an_install_profile() {
        // A portable launch starts empty. The install profile may hold settings and ink, but
        // it must not be read or copied into LuoCastData.
        let root = tempfile::tempdir().unwrap();
        let install = root.path().join("install");
        let exe_dir = root.path().join("usb");
        std::fs::create_dir_all(install.join("config").join("ink")).unwrap();
        std::fs::write(install.join("config").join("settings.json"), b"install-sentinel").unwrap();
        std::fs::write(install.join("config").join("ink").join("deck.json"), b"install-ink").unwrap();
        std::fs::create_dir_all(&exe_dir).unwrap();

        let choice = choose_data_root(true, Some(&exe_dir), &install).unwrap();
        let info = prepare_data_root(&choice);
        assert_eq!(info.mode, crate::types::DataMode::Portable);
        assert_eq!(info.path, exe_dir.join(PORTABLE_DIR_NAME).to_string_lossy());
        assert!(!info.migrated);
        assert!(!exe_dir.join(PORTABLE_DIR_NAME).join("config").join("settings.json").exists());
        assert!(!exe_dir.join(PORTABLE_DIR_NAME).join("config").join("ink").exists());
        assert_eq!(
            std::fs::read(install.join("config").join("settings.json")).unwrap(),
            b"install-sentinel"
        );
    }

    #[test]
    fn an_existing_portable_root_is_not_overwritten() {
        let root = tempfile::tempdir().unwrap();
        let exe_dir = root.path().join("usb");
        let target = exe_dir.join(PORTABLE_DIR_NAME);
        std::fs::create_dir_all(target.join("config")).unwrap();
        std::fs::write(target.join("config").join("settings.json"), b"portable-sentinel").unwrap();
        let choice = choose_data_root(true, Some(&exe_dir), Path::new("")).unwrap();
        let info = prepare_data_root(&choice);
        assert!(!info.created);
        assert_eq!(
            std::fs::read(target.join("config").join("settings.json")).unwrap(),
            b"portable-sentinel"
        );
    }
}
