//! Optional, license-curated font packs.
//!
//! Only fonts whose license permits redistribution are listed here. The manifest is compiled
//! in (URL + SHA-256); the renderer cannot pass an arbitrary URL. Downloads are capped,
//! verified before writing, and installed into the per-user font directory on Windows.

use std::io::Read;
use std::path::{Path, PathBuf};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::AppHandle;

const MAX_FONT_BYTES: u64 = 48 * 1024 * 1024;

struct Pack {
    id: &'static str,
    name: &'static str,
    description: &'static str,
    license: &'static str,
    license_file: &'static str,
    license_text: &'static str,
    file: &'static str,
    url: &'static str,
    sha256: &'static str,
    size_mb: u32,
}

const PACKS: &[Pack] = &[
    Pack {
        id: "noto-sans-sc",
        name: "Noto Sans SC",
        description: "思源黑体风格的简体中文无衬线字体",
        license: "SIL Open Font License 1.1",
        license_file: "NotoSansSC-OFL.txt",
        license_text: include_str!("../resources/licenses/NotoSansSC-OFL.txt"),
        file: "NotoSansSC-VF.ttf",
        // Pinned to the exact google/fonts commit whose SHA-256 is below. Using main let
        // the bytes drift while the compiled hash stayed fixed, turning installs into a
        // permanent checksum failure after any upstream update.
        url: "https://raw.githubusercontent.com/google/fonts/2894aab31764f10f29c421bdfd2340d3b382d384/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf",
        sha256: "a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da",
        size_mb: 17,
    },
    Pack {
        id: "noto-serif-sc",
        name: "Noto Serif SC",
        description: "思源宋体风格的简体中文衬线字体",
        license: "SIL Open Font License 1.1",
        license_file: "NotoSerifSC-OFL.txt",
        license_text: include_str!("../resources/licenses/NotoSerifSC-OFL.txt"),
        file: "NotoSerifSC-VF.ttf",
        url: "https://raw.githubusercontent.com/google/fonts/2e61f4355afd22b801791b0df176065082423b87/ofl/notoserifsc/NotoSerifSC%5Bwght%5D.ttf",
        sha256: "050080d9255a86808f2945bffac582b31ef32bc36411ce29563b4961670c66f9",
        size_mb: 24,
    },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontPackInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub license: String,
    pub size_mb: u32,
    pub installed: bool,
    pub path: Option<String>,
}

fn font_dir(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let local = dirs::data_local_dir().ok_or_else(|| "无法确定本地字体目录".to_string())?;
        Ok(local.join("Microsoft").join("Windows").join("Fonts"))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(crate::paths::data_root(app).join("fonts"))
    }
}

fn pack_path(app: &AppHandle, pack: &Pack) -> Result<PathBuf, String> {
    Ok(font_dir(app)?.join(pack.file))
}

#[tauri::command]
pub fn list_font_packs(app: AppHandle) -> Vec<FontPackInfo> {
    PACKS
        .iter()
        .map(|pack| {
            let path = pack_path(&app, pack).ok();
            let installed = path.as_ref().map(|p| p.is_file()).unwrap_or(false);
            FontPackInfo {
                id: pack.id.to_string(),
                name: pack.name.to_string(),
                description: pack.description.to_string(),
                license: pack.license.to_string(),
                size_mb: pack.size_mb,
                installed,
                path: path.filter(|p| p.is_file()).map(|p| p.to_string_lossy().to_string()),
            }
        })
        .collect()
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{:02x}", byte));
    }
    out
}

fn download(url: &str) -> Result<Vec<u8>, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(120))
        // The manifest URL is pinned; redirects are refused so a moved/broken upstream
        // cannot quietly redirect the download to another host.
        .redirects(0)
        .user_agent(concat!("LuoCast/", env!("CARGO_PKG_VERSION")))
        .build();
    let response = agent
        .get(url)
        .call()
        .map_err(|error| format!("字体下载失败：{error}"))?;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(MAX_FONT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("读取字体下载内容失败：{error}"))?;
    if bytes.len() as u64 > MAX_FONT_BYTES {
        return Err("字体文件超过大小上限".into());
    }
    Ok(bytes)
}

#[cfg(windows)]
fn register_windows(path: &Path, name: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "gdi32")]
    extern "system" {
        fn AddFontResourceW(file_name: *const u16) -> i32;
        fn RemoveFontResourceW(file_name: *const u16) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn SendMessageW(hwnd: *mut std::ffi::c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
    }

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let added = unsafe { AddFontResourceW(wide.as_ptr()) };
    if added == 0 {
        return Err("Windows 未能注册该字体".into());
    }
    let key = r"HKCU\Software\Microsoft\Windows NT\CurrentVersion\Fonts";
    let value = format!("{name} (TrueType)");
    let path_text = path.to_string_lossy().to_string();
    let status = std::process::Command::new("reg")
        .args([
            "add",
            key,
            "/v",
            &value,
            "/t",
            "REG_SZ",
            "/d",
            &path_text,
            "/f",
        ])
        .status()
        .map_err(|error| format!("写入字体注册表失败：{error}"))?;
    if !status.success() {
        unsafe {
            RemoveFontResourceW(wide.as_ptr());
        }
        return Err("写入字体注册表失败".into());
    }
    // Tell running applications (including this WebView2 session) that the font table
    // changed; without WM_FONTCHANGE the newly installed face can stay invisible until
    // the next login.
    unsafe {
        const HWND_BROADCAST: *mut std::ffi::c_void = 0xffff as *mut std::ffi::c_void;
        const WM_FONTCHANGE: u32 = 0x001d;
        SendMessageW(HWND_BROADCAST, WM_FONTCHANGE, 0, 0);
    }
    Ok(())
}

#[cfg(not(windows))]
fn register_windows(_path: &Path, _name: &str) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub async fn install_font_pack(app: AppHandle, id: String) -> Result<FontPackInfo, String> {
    tauri::async_runtime::spawn_blocking(move || install_font_pack_blocking(&app, &id))
        .await
        .map_err(|error| format!("字体安装任务失败：{error}"))?
}

fn install_font_pack_blocking(app: &AppHandle, id: &str) -> Result<FontPackInfo, String> {
    let pack = PACKS
        .iter()
        .find(|pack| pack.id == id)
        .ok_or_else(|| "未知的字体包".to_string())?;
    let dir = font_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建字体目录失败：{error}"))?;
    let target = dir.join(pack.file);
    let installed_before = target.is_file();
    let existing_ok = if installed_before {
        std::fs::read(&target)
            .map(|bytes| hex(&Sha256::digest(&bytes)) == pack.sha256)
            .unwrap_or(false)
    } else {
        false
    };
    if !existing_ok {
        let bytes = download(pack.url)?;
        let digest = hex(&Sha256::digest(&bytes));
        if digest != pack.sha256 {
            return Err("字体校验失败（SHA-256 不匹配）".into());
        }
        let temp = dir.join(format!("{}.download", pack.file));
        std::fs::write(&temp, &bytes).map_err(|error| format!("写入字体失败：{error}"))?;
        if installed_before {
            let _ = std::fs::remove_file(&target);
        }
        if let Err(error) = std::fs::rename(&temp, &target) {
            let _ = std::fs::remove_file(&temp);
            return Err(format!("安装字体失败：{error}"));
        }
    }
    let license = dir.join(pack.license_file);
    std::fs::write(&license, pack.license_text)
        .map_err(|error| format!("写入字体许可证失败：{error}"))?;
    if let Err(error) = register_windows(&target, pack.name) {
        if !installed_before {
            let _ = std::fs::remove_file(&target);
            let _ = std::fs::remove_file(&license);
        }
        return Err(error);
    }
    Ok(FontPackInfo {
        id: pack.id.to_string(),
        name: pack.name.to_string(),
        description: pack.description.to_string(),
        license: pack.license.to_string(),
        size_mb: pack.size_mb,
        installed: true,
        path: Some(target.to_string_lossy().to_string()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn font_manifest_is_pinned_and_ships_full_ofl() {
        assert_eq!(PACKS.len(), 2);
        for pack in PACKS {
            assert!(pack.url.contains("/google/fonts/"), "{}", pack.url);
            assert!(pack.url.contains("/raw.githubusercontent.com/"), "{}", pack.url);
            assert!(!pack.url.contains("/main/"), "main must not be used: {}", pack.url);
            assert_eq!(pack.sha256.len(), 64);
            assert!(pack.sha256.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(pack.license_text.contains("SIL Open Font License"), "{}", pack.id);
            assert!(pack.license_text.len() > 3000, "{} license is truncated", pack.id);
            assert!(pack.license_file.ends_with("OFL.txt"));
        }
    }
}
