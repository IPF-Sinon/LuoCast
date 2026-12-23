//! Saving one slide as a picture, or as a one-picture page.
//!
//! The renderer already did the hard part: it rendered the slide it was showing into a
//! PNG, with its fonts, its ink and the elements the presenter dragged. This module owns
//! everything after that, and deliberately owns it rather than trusting the caller:
//!
//!   - the invoking webview must be the main window;
//!   - the payload is base64 PNG bytes, never a path and never HTML;
//!   - the picture is decoded before anything is written, so a corrupt buffer cannot
//!     produce a file that only fails when the teacher opens it;
//!   - the destination comes from the native save dialog, never from the renderer;
//!   - the extension is fixed by the format, because a share file with a wrong or
//!     missing extension does not open on the machine it is sent to;
//!   - the write is atomic, and a cancelled dialog writes nothing at all.
//!
//! The HTML export is a fixed template built here, with one data URL in it. Letting the
//! renderer supply markup would make this command a way to write arbitrary files, which
//! is the one thing a save command must never be.

use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// Longest edge of a snapshot. A 4K projector is 3840 wide, so this covers one.
pub const MAX_LONG_SIDE: u32 = 4096;

/// Total pixels. 4096 x 4096 would be 16.8 MP, so this is the tighter of the two.
pub const MAX_PIXELS: u64 = 16_000_000;

/// Bytes of PNG data. The renderer refuses the same number before it hands anything over.
pub const MAX_BYTES: usize = 32 * 1024 * 1024;

/// The eight bytes every PNG starts with.
const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

/// The tail every complete PNG ends with: IEND's zero length, its type, its CRC.
///
/// Checking it is what distinguishes "the last chunk was written" from "the file was cut
/// off in the middle of the pixel stream", which a header-only check cannot tell apart.
const PNG_TAIL: [u8; 12] = [
    0, 0, 0, 0, b'I', b'E', b'N', b'D', 0xae, 0x42, 0x60, 0x82,
];

// ------------------------------------------------------------------ shapes

/// What the user asked to save.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SnapshotFormat {
    Png,
    Html,
}

impl SnapshotFormat {
    /// The one extension this format is written with.
    pub fn extension(self) -> &'static str {
        match self {
            SnapshotFormat::Png => "png",
            SnapshotFormat::Html => "html",
        }
    }

    fn filter_label(self) -> &'static str {
        match self {
            SnapshotFormat::Png => "PNG 图片",
            SnapshotFormat::Html => "网页（单图）",
        }
    }
}

/// What the renderer sends.
///
/// Field names are camelCase because the renderer is TypeScript; the values are checked,
/// not believed. The title is a display name: it is only ever used as text (escaped) or
/// as the seed of a file name (sanitised), never as a path.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideSnapshotPayload {
    /// PNG bytes as standard base64. A data URL prefix is accepted and stripped.
    pub png_base64: String,
    pub format: SnapshotFormat,
    /// Deck or tab name for the caption and the suggested file name.
    pub title: String,
    /// Zero-based page index.
    pub page_index: u32,
    pub page_count: u32,
}

/// What the renderer gets back.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideSnapshotSave {
    pub saved: bool,
    /// Where it went, for a "saved to" message. None when the dialog was cancelled.
    pub path: Option<String>,
    pub bytes: u64,
    pub format: SnapshotFormat,
}

/// The size read from a PNG's own header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PngHeader {
    pub width: u32,
    pub height: u32,
}

/// A validated snapshot, ready to be written.
pub struct PreparedSnapshot {
    pub format: SnapshotFormat,
    pub png: Vec<u8>,
    pub header: PngHeader,
    /// Sanitised; used to start the dialog with a sensible name.
    pub file_name: String,
    /// Raw, for the caption: escaping happens when the HTML is built.
    pub title: String,
    pub caption: String,
}

// ------------------------------------------------------------------ png checks

/// Read the size out of a PNG header without decoding the picture.
///
/// The dimensions have to be checked before decoding, because decoding is exactly the
/// expensive thing an oversized image is asking for.
pub fn png_header(bytes: &[u8]) -> Result<PngHeader, String> {
    if bytes.len() < 33 {
        return Err("图片数据太短，不是完整 PNG".into());
    }
    if bytes[0..8] != PNG_MAGIC[..] {
        return Err("图片不是 PNG".into());
    }
    let length = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    if length != 13 || bytes[12..16] != b"IHDR"[..] {
        return Err("PNG 头部缺失".into());
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if width == 0 || height == 0 {
        return Err("PNG 尺寸为 0".into());
    }
    if !bytes.ends_with(&PNG_TAIL) {
        return Err("PNG 数据不完整".into());
    }
    Ok(PngHeader { width, height })
}

/// Decode the picture to prove it is a picture.
///
/// A header can be well formed while the pixel stream is truncated or corrupt, and a file
/// that only fails when the teacher opens it is worse than an error now. The image crate
/// is already a dependency for the TIFF logos in spreadsheets, so its PNG path costs
/// nothing extra here.
fn decode_png(bytes: &[u8]) -> Result<(u32, u32), String> {
    let image = image::load_from_memory_with_format(bytes, image::ImageFormat::Png)
        .map_err(|error| format!("PNG 无法解码：{error}"))?;
    Ok((image.width(), image.height()))
}

/// Every check the renderer's picture has to pass before anything is written.
pub fn check_png(bytes: &[u8]) -> Result<PngHeader, String> {
    if bytes.is_empty() {
        return Err("图片数据是空的".into());
    }
    if bytes.len() > MAX_BYTES {
        return Err(format!(
            "图片有 {} 字节，超过 {} 字节上限",
            bytes.len(),
            MAX_BYTES
        ));
    }
    let header = png_header(bytes)?;
    if header.width > MAX_LONG_SIDE || header.height > MAX_LONG_SIDE {
        return Err(format!(
            "图片的边长 {}x{} 超过 {} 像素上限",
            header.width, header.height, MAX_LONG_SIDE
        ));
    }
    if header.width as u64 * header.height as u64 > MAX_PIXELS {
        return Err(format!(
            "图片有 {} 万像素，超过 {} 万像素上限",
            header.width as u64 * header.height as u64 / 10_000,
            MAX_PIXELS / 10_000
        ));
    }
    let (width, height) = decode_png(bytes)?;
    if width != header.width || height != header.height {
        return Err("PNG 头部尺寸与实际尺寸不一致".into());
    }
    Ok(header)
}

// ------------------------------------------------------------------ base64

/// Decode standard base64, accepting an optional data URL prefix.
///
/// Written out rather than pulled in: the only base64 in this crate is this round trip,
/// and one decoder that validates is easier to reason about than a dependency whose
/// leniency has to be looked up.
pub fn base64_decode(text: &str) -> Result<Vec<u8>, String> {
    let raw = match text.find(',') {
        Some(comma) if text[..comma].starts_with("data:") => {
            if !text[..comma].contains(";base64") {
                return Err("数据地址不是 base64".into());
            }
            &text[comma + 1..]
        }
        _ => text,
    };
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("图片数据是空的".into());
    }
    if raw.len() % 4 != 0 {
        return Err("base64 长度不是 4 的倍数".into());
    }
    // Refuse before allocating: four characters stand for three bytes.
    if raw.len() / 4 * 3 > MAX_BYTES + 3 {
        return Err(format!("图片数据超过 {} 字节上限", MAX_BYTES));
    }

    let padding = if raw.ends_with("==") {
        2
    } else if raw.ends_with('=') {
        1
    } else {
        0
    };

    let groups = raw.len() / 4;
    let mut out = Vec::with_capacity(groups * 3 - padding);
    for (index, group) in raw.as_bytes().chunks_exact(4).enumerate() {
        let last = index + 1 == groups;
        let mut values = [0u8; 4];
        for (slot, byte) in group.iter().copied().enumerate() {
            values[slot] = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                b'=' if last => 0,
                _ => return Err("base64 含非法字符".into()),
            };
        }
        let packed = (values[0] as u32) << 18
            | (values[1] as u32) << 12
            | (values[2] as u32) << 6
            | values[3] as u32;
        out.push((packed >> 16) as u8);
        // The padding applies to the LAST group only. Testing `padding` alone, as this
        // did, dropped the second and third byte of every group in a string that happened
        // to end with '=' — a 70-byte picture arrived here 23 bytes long.
        if !last || padding < 2 {
            out.push((packed >> 8) as u8);
        }
        if !last || padding < 1 {
            out.push(packed as u8);
        }
    }
    Ok(out)
}

/// Standard base64 with padding, for the data URL in the HTML export.
pub fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for group in bytes.chunks(3) {
        let a = group[0] as u32;
        let b = group.get(1).copied().unwrap_or(0) as u32;
        let c = group.get(2).copied().unwrap_or(0) as u32;
        let packed = (a << 16) | (b << 8) | c;
        let mut encoded = [b'='; 4];
        encoded[0] = ALPHABET[(packed >> 18) as usize & 0x3f];
        encoded[1] = ALPHABET[(packed >> 12) as usize & 0x3f];
        if group.len() > 1 {
            encoded[2] = ALPHABET[(packed >> 6) as usize & 0x3f];
        }
        if group.len() > 2 {
            encoded[3] = ALPHABET[packed as usize & 0x3f];
        }
        // ASCII by construction, so the four bytes are four characters.
        for byte in encoded {
            out.push(byte as char);
        }
    }
    out
}

// ------------------------------------------------------------------ naming

/// Escape text for HTML character data and attribute values.
pub fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            // A control character would make the page invalid rather than merely ugly.
            c if (c as u32) < 0x20 && c != '\t' && c != '\n' && c != '\r' => {}
            c => out.push(c),
        }
    }
    out
}

/// Strip everything Windows refuses in a file name, and anything that looks like a path.
///
/// The dialog starts with this, and a title that is empty (a tab with no name yet) falls
/// back rather than producing a file called " 第1页.png".
pub fn sanitise_title(title: &str) -> String {
    let mut cleaned = String::with_capacity(title.len());
    let mut kept = 0usize;
    for character in title.chars() {
        if kept >= 80 {
            break;
        }
        let forbidden = matches!(character, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            || character.is_control();
        cleaned.push(if forbidden { ' ' } else { character });
        kept += 1;
    }
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(|c: char| c == '.' || c == ' ');
    if trimmed.is_empty() {
        "洛映快照".to_string()
    } else {
        trimmed.to_string()
    }
}

/// The name the save dialog starts with.
pub fn default_file_name(title: &str, page_index: u32, extension: &str) -> String {
    format!(
        "{} 第{}页.{}",
        sanitise_title(title),
        page_index.saturating_add(1),
        extension
    )
}

/// Force the one extension the format is written with.
///
/// The dialog already suggests it, but the user can type anything, and a PNG called .jpg
/// is a file that opens as a broken image. Only the extension is touched; a directory in
/// the path is left alone.
pub fn force_extension(path: PathBuf, extension: &str) -> PathBuf {
    let mut path = path;
    let already = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case(extension))
        .unwrap_or(false);
    if !already {
        if path.file_name().is_none() {
            path.set_file_name(format!("洛映快照.{extension}"));
            return path;
        }
        path.set_extension(extension);
    }
    path
}

// ------------------------------------------------------------------ html

/// The caption under the picture, in the words the UI uses.
pub fn caption_for(title: &str, page_index: u32, page_count: u32) -> String {
    let page = page_index.saturating_add(1);
    let total = page_count.max(page);
    let name = title.trim();
    format!(
        "{} · 第 {} 页 / 共 {} 页",
        if name.is_empty() { "演示文稿" } else { name },
        page,
        total
    )
}

/// Build the one-picture page.
///
/// A fixed template rather than a document the renderer assembled: the only variable part
/// is the base64 of bytes this module already decoded and re-encoded, so no caller input
/// ever reaches the markup unescaped. The CSP allows no script and no network at all,
/// which is what makes opening a shared file safe on a school machine.
pub fn html_document(title: &str, caption: &str, png: &[u8], header: PngHeader) -> String {
    let name = title.trim();
    let safe_title = escape_html(if name.is_empty() { "洛映快照" } else { name });
    let safe_caption = escape_html(caption);
    let data_url = base64_encode(png);

    let mut html = String::with_capacity(data_url.len() + 1400);
    html.push_str("<!DOCTYPE html>\n<html lang=\"zh-CN\">\n<head>\n");
    html.push_str("<meta charset=\"utf-8\">\n");
    html.push_str(
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'\">\n",
    );
    html.push_str("<meta name=\"referrer\" content=\"no-referrer\">\n");
    html.push_str("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n");
    html.push_str("<title>");
    html.push_str(&safe_title);
    html.push_str("</title>\n<style>\n");
    html.push_str("html,body{margin:0;padding:0;background:#f1f5f9;}\n");
    html.push_str("body{font-family:\"Microsoft YaHei\",\"PingFang SC\",\"Segoe UI\",system-ui,sans-serif;color:#0f172a;}\n");
    html.push_str("main{max-width:1280px;margin:0 auto;padding:24px 16px 40px;}\n");
    html.push_str("figure{margin:0;}\n");
    html.push_str("img{display:block;width:100%;height:auto;border-radius:10px;background:#fff;box-shadow:0 10px 30px rgba(15,23,42,.18);}\n");
    html.push_str("figcaption{margin-top:12px;font-size:14px;line-height:1.6;color:#475569;text-align:center;}\n");
    html.push_str("</style>\n</head>\n<body>\n<main>\n<figure>\n");
    html.push_str("<img src=\"data:image/png;base64,");
    html.push_str(&data_url);
    html.push_str("\" width=\"");
    html.push_str(&header.width.to_string());
    html.push_str("\" height=\"");
    html.push_str(&header.height.to_string());
    html.push_str("\" alt=\"");
    html.push_str(&safe_caption);
    html.push_str("\">\n<figcaption>");
    html.push_str(&safe_caption);
    html.push_str("</figcaption>\n</figure>\n</main>\n</body>\n</html>\n");
    html
}

// ------------------------------------------------------------------ prepare and write

/// Turn a payload into something worth writing, without touching the disk.
///
/// Split from the dialog on purpose: everything here can be tested without a desktop, and
/// a payload that fails these checks never opens a save dialog the user then has to
/// cancel.
pub fn prepare(payload: &SlideSnapshotPayload) -> Result<PreparedSnapshot, String> {
    let png = base64_decode(&payload.png_base64)?;
    let header = check_png(&png)?;
    let title = if payload.title.trim().is_empty() {
        "洛映快照".to_string()
    } else {
        payload.title.trim().to_string()
    };
    Ok(PreparedSnapshot {
        format: payload.format,
        png,
        header,
        file_name: default_file_name(&title, payload.page_index, payload.format.extension()),
        caption: caption_for(&title, payload.page_index, payload.page_count),
        title,
    })
}

/// The bytes that go into the file, per format.
pub fn export_bytes(prepared: &PreparedSnapshot) -> Vec<u8> {
    match prepared.format {
        // Byte for byte: re-encoding a PNG the renderer already tuned would change its
        // pixels for no gain.
        SnapshotFormat::Png => prepared.png.clone(),
        SnapshotFormat::Html => html_document(
            &prepared.title,
            &prepared.caption,
            &prepared.png,
            prepared.header,
        )
        .into_bytes(),
    }
}

/// Write a file, or write nothing when there is no destination.
///
/// The None arm is the cancelled dialog. It is an explicit branch rather than an early
/// return inside the command so a test can prove that cancelling leaves no zero-byte file
/// behind: the classic way a share button loses a teacher's confidence.
pub fn write_export(
    prepared: &PreparedSnapshot,
    target: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    let Some(target) = target else {
        return Ok(None);
    };
    let path = force_extension(target, prepared.format.extension());
    let bytes = export_bytes(prepared);
    atomic_write(&path, &bytes)?;
    Ok(Some(path))
}

/// Replace a file in one step, so a half-written picture is never what the user shares.
///
/// The temporary file lives in the same directory, which is what makes the rename atomic:
/// across volumes it would be a copy, and a crash halfway would leave a truncated PNG.
/// create_new is deliberate — a leftover temporary from another run must not be reused.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("没有可写的内容".into());
    }
    let directory = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(|parent| parent.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "保存路径没有文件名".to_string())?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temporary = directory.join(format!(".{}.{}.{}.tmp", name, std::process::id(), stamp));

    let written = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(error) = written {
        let _ = std::fs::remove_file(&temporary);
        return Err(format!("写入临时文件失败：{error}"));
    }

    if let Err(error) = std::fs::rename(&temporary, path) {
        let _ = std::fs::remove_file(&temporary);
        return Err(format!("替换目标文件失败：{error}"));
    }
    Ok(())
}

// ------------------------------------------------------------------ trust

/// Only the app's own window may save.
///
/// The renderer runs in one window, so anything else asking for this command is either a
/// future extra window that has not been considered, or something with no business
/// writing files in the user's name. Cheap to check, and the check is the difference
/// between an internal helper and an open file-writing service.
pub fn require_main_window(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("保存快照只接受主窗口的请求".into())
    }
}

// ------------------------------------------------------------------ command

/// Save the slide the presenter just shared.
///
/// The dialog runs on a blocking thread because it is a modal native window, which must
/// not be opened from the async runtime's own thread.
#[tauri::command]
pub async fn save_slide_snapshot(
    app: AppHandle,
    window: tauri::WebviewWindow,
    payload: SlideSnapshotPayload,
) -> Result<SlideSnapshotSave, String> {
    require_main_window(window.label())?;
    // The label above is only meaningful while the app declares exactly one window; this
    // keeps it true if a second one is ever added by accident.
    if app.get_webview_window("main").is_none() {
        return Err("主窗口不存在".into());
    }

    let prepared = prepare(&payload)?;
    let suggested = prepared.file_name.clone();
    let label = prepared.format.filter_label();
    let extension = prepared.format.extension();
    let format = prepared.format;

    let parent = app.get_webview_window("main");
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let extensions: [&str; 1] = [extension];
        let mut dialog = rfd::FileDialog::new()
            .set_title("保存当前页")
            .set_file_name(&suggested)
            .add_filter(label, &extensions);
        if let Some(parent) = parent.as_ref() {
            dialog = dialog.set_parent(parent);
        }
        dialog.save_file().map(PathBuf::from)
    })
    .await
    .map_err(|error| format!("保存对话框异常：{error}"))?;

    let written = write_export(&prepared, picked)?;
    let bytes = match &written {
        Some(path) => std::fs::metadata(path).map(|meta| meta.len()).unwrap_or(0),
        None => 0,
    };
    Ok(SlideSnapshotSave {
        saved: written.is_some(),
        path: written.map(|path| path.to_string_lossy().to_string()),
        bytes,
        format,
    })
}

// ------------------------------------------------------------------ tests

#[cfg(test)]
mod tests {
    use super::*;

    /// A real 1x1 RGBA PNG: the smallest thing that exercises the decoder.
    ///
    /// Written as bytes rather than base64 on purpose. The fixture used to be a base64
    /// string run through this module's own decoder, which made every test of the PNG
    /// path depend on the base64 code being right first — and the first CI run proved the
    /// point by reporting "图片数据太短" for a picture that was 70 bytes long.
    const ONE_BY_ONE_PNG: [u8; 70] = [
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
        0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01,
        0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
        0x54, 0x78, 0xda, 0x63, 0xfc, 0xcf, 0xc0, 0x50, 0x0f, 0x00,
        0x04, 0x85, 0x01, 0x80, 0x84, 0xa9, 0x8c, 0x21, 0x00, 0x00,
        0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

    fn tiny_png() -> Vec<u8> {
        ONE_BY_ONE_PNG.to_vec()
    }

    fn payload(png: Vec<u8>, format: SnapshotFormat) -> SlideSnapshotPayload {
        SlideSnapshotPayload {
            png_base64: base64_encode(&png),
            format,
            title: "第2课时 DNA 的结构".to_string(),
            page_index: 34,
            page_count: 52,
        }
    }

    /// A header-only PNG with chosen dimensions, for the limit checks that must happen
    /// before any decoding.
    fn header_bytes(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = PNG_MAGIC.to_vec();
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
        bytes.extend_from_slice(&PNG_TAIL);
        bytes
    }

    #[test]
    fn base64_round_trips_every_padding() {
        // Length 0 is not a picture and is refused by the decoder on purpose; every
        // real length, including all three paddings, has to come back byte for byte.
        for length in 1..12usize {
            let bytes: Vec<u8> = (0..length).map(|value| (value * 37 + 11) as u8).collect();
            let text = base64_encode(&bytes);
            assert_eq!(text.len() % 4, 0);
            assert_eq!(base64_decode(&text).unwrap(), bytes, "length {length}");
        }
    }

    #[test]
    fn a_data_url_prefix_is_accepted() {
        let bytes = tiny_png();
        let text = format!("data:image/png;base64,{}", base64_encode(&bytes));
        assert_eq!(base64_decode(&text).unwrap(), bytes);
    }

    #[test]
    fn a_data_url_prefix_that_is_not_base64_is_refused() {
        assert!(base64_decode("data:image/png,raw-bytes").is_err());
    }

    #[test]
    fn invalid_base64_is_refused_rather_than_guessed() {
        assert!(base64_decode("abc").is_err());
        assert!(base64_decode("ab$d").is_err());
        assert!(base64_decode("    ").is_err());
    }

    #[test]
    fn the_png_header_is_read_without_decoding_pixels() {
        let header = png_header(&tiny_png()).unwrap();
        assert_eq!(header, PngHeader { width: 1, height: 1 });
    }

    #[test]
    fn a_complete_png_decodes_and_passes() {
        assert_eq!(
            check_png(&tiny_png()).unwrap(),
            PngHeader { width: 1, height: 1 }
        );
    }

    #[test]
    fn a_truncated_png_is_refused() {
        let mut bytes = tiny_png();
        bytes.truncate(bytes.len() - 8);
        assert!(check_png(&bytes).is_err());
    }

    #[test]
    fn something_that_is_not_a_png_is_refused() {
        assert!(check_png(b"not a png at all, just some bytes in a row").is_err());
    }

    #[test]
    fn a_picture_longer_than_the_side_limit_is_refused() {
        let bytes = header_bytes(MAX_LONG_SIDE + 1, 100);
        let error = check_png(&bytes).unwrap_err();
        assert!(error.contains("边长"), "{error}");
    }

    #[test]
    fn a_picture_over_the_pixel_budget_is_refused() {
        // Both sides are legal; the product is not (4001 * 4001 = 16,008,001).
        let bytes = header_bytes(4001, 4001);
        let error = check_png(&bytes).unwrap_err();
        assert!(error.contains("像素"), "{error}");
    }

    #[test]
    fn an_empty_picture_is_refused() {
        assert!(check_png(&[]).is_err());
    }

    #[test]
    fn html_escapes_input_and_carries_no_script() {
        let png = tiny_png();
        let html = html_document(
            "<script>alert(1)</script>",
            &caption_for("a&b", 0, 3),
            &png,
            PngHeader { width: 1, height: 1 },
        );
        assert!(!html.contains("<script>"), "unescaped input reached the markup");
        assert!(html.contains("&lt;script&gt;"));
        assert!(html.contains("a&amp;b"));
        // Exactly one picture, as a data URL, and a policy that forbids network use.
        assert_eq!(html.matches("data:image/png;base64,").count(), 1);
        assert!(html.contains("default-src 'none'"));
        assert!(!html.contains("http://"));
        assert!(html.contains("width=\"1\" height=\"1\""));
    }

    #[test]
    fn file_names_cannot_carry_a_path() {
        let name = default_file_name("../../etc:pass\\wd?*", 0, "png");
        assert!(!name.contains('/'), "{name}");
        assert!(!name.contains('\\'), "{name}");
        assert!(!name.contains(':'), "{name}");
        assert!(name.ends_with("第1页.png"), "{name}");
    }

    #[test]
    fn an_empty_title_falls_back() {
        assert_eq!(default_file_name("   ", 0, "html"), "洛映快照 第1页.html");
    }

    #[test]
    fn the_extension_is_forced_to_match_the_format() {
        let path = force_extension(PathBuf::from("/tmp/分享.jpg"), "png");
        assert_eq!(path, PathBuf::from("/tmp/分享.png"));
        // Already right, including a different case: left alone.
        let path = force_extension(PathBuf::from("/tmp/分享.PNG"), "png");
        assert_eq!(path, PathBuf::from("/tmp/分享.PNG"));
    }

    #[test]
    fn a_png_export_writes_exactly_the_bytes_it_was_given() {
        let prepared = prepare(&payload(tiny_png(), SnapshotFormat::Png)).unwrap();
        assert_eq!(export_bytes(&prepared), tiny_png());
    }

    #[test]
    fn an_html_export_embeds_the_picture_it_was_given() {
        let prepared = prepare(&payload(tiny_png(), SnapshotFormat::Html)).unwrap();
        let html = String::from_utf8(export_bytes(&prepared)).unwrap();
        assert!(html.contains(&base64_encode(&tiny_png())));
        assert!(html.contains("第 35 页 / 共 52 页"));
    }

    #[test]
    fn a_cancelled_dialog_writes_nothing_at_all() {
        let directory = tempfile::tempdir().unwrap();
        let prepared = prepare(&payload(tiny_png(), SnapshotFormat::Png)).unwrap();
        // No destination, no file: not even a zero-byte one.
        assert!(write_export(&prepared, None).unwrap().is_none());
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 0);
    }

    #[test]
    fn writing_replaces_the_previous_file_in_one_step() {
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("快照.png");
        std::fs::write(&target, b"old").unwrap();

        let prepared = prepare(&payload(tiny_png(), SnapshotFormat::Png)).unwrap();
        let wrote = write_export(&prepared, Some(target.clone()))
            .unwrap()
            .unwrap();
        assert_eq!(wrote, target);
        assert_eq!(std::fs::read(&target).unwrap(), tiny_png());

        // The temporary file must be gone: a leftover would break the next create_new
        // with an error nobody can explain.
        let names: Vec<String> = std::fs::read_dir(directory.path())
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["快照.png".to_string()]);
    }

    #[test]
    fn the_saved_file_gets_the_forced_extension() {
        let directory = tempfile::tempdir().unwrap();
        let prepared = prepare(&payload(tiny_png(), SnapshotFormat::Html)).unwrap();
        let target = directory.path().join("分享.png");
        let wrote = write_export(&prepared, Some(target)).unwrap().unwrap();
        assert_eq!(wrote.extension().and_then(|value| value.to_str()), Some("html"));
    }

    #[test]
    fn only_the_main_window_may_save() {
        assert!(require_main_window("main").is_ok());
        assert!(require_main_window("other").is_err());
        assert!(require_main_window("").is_err());
    }

    #[test]
    fn a_payload_with_an_empty_picture_is_refused_before_the_dialog() {
        let payload = SlideSnapshotPayload {
            png_base64: String::new(),
            format: SnapshotFormat::Png,
            title: "x".into(),
            page_index: 0,
            page_count: 1,
        };
        assert!(prepare(&payload).is_err());
    }
}
