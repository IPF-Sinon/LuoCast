//! The IPC surface, invoked from the renderer.
//!
//! OWNER: lead
//!
//! Every command here maps one to one onto a method the React app already calls on
//! window.api, so the frontend keeps working without being rewritten.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::types::*;
use crate::{deck_id, index_parse, ink, open_progress, paths, settings, window_state, zip_vfs};

/// Whether a show is running.
///
/// Deliberately NOT the same question as "is the window fullscreen". The two used to be
/// one flag, so the UI switched into presentation mode on any focus or resize event while
/// fullscreen, and leaving fullscreen ended the show. A presenter who only wants a bigger
/// window is not presenting.
static PRESENTING: AtomicBool = AtomicBool::new(false);

/// Whether a show is running, for the window event handler.
pub fn presentation_active() -> bool {
    PRESENTING.load(Ordering::SeqCst)
}

/// How long to wait for the window to settle on its post-transition size.
///
/// A fullscreen transition reports several sizes on the way in and out. Recording the
/// first one after the transition is how the fullscreen size got written down as the
/// window's normal size.
const SETTLE_DELAY: Duration = Duration::from_millis(350);

/// Resume geometry recording once the window is back at a size the user chose.
fn settle_geometry(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SETTLE_DELAY);
        let Some(window) = handle.get_webview_window("main") else {
            return;
        };
        // Still fullscreen, or still showing: every size the window reports is transient,
        // so recording stays off until it is not.
        if presentation_active() || window.is_fullscreen().unwrap_or(false) {
            return;
        }
        window_state::resume();
        window_state::remember(&window);
        window_state::schedule_save(&handle);
    });
}

/// The part that makes an archive a Word document rather than a deck.
const WORD_MAIN_PART: &str = "word/document.xml";
/// The macro project a .docm carries and a .docx does not.
const WORD_MACRO_PART: &str = "word/vbaProject.bin";

/// Whether an open archive is a Word document.
///
/// The archive's contents decide, not the file name: a presentation and a document
/// are both ZIPs, and a file renamed between the two extensions must still open.
fn is_word_document(vfs: &zip_vfs::ZipVfs) -> bool {
    vfs.has(WORD_MAIN_PART)
}

/// A4 at 96 DPI, which is Word's default page and what a caller that has not read
/// word/document.xml yet should assume.
fn a4_size() -> PageSize {
    PageSize {
        width: 794.0,
        height: 1123.0,
    }
}

/// Process-wide state.
pub struct AppState {
    /// A deck path passed on the command line, consumed once at startup.
    pub pending_open_path: Mutex<Option<String>>,
    /// Decks opened with the native renderer, so their parts can be served.
    pub native_decks: Mutex<std::collections::HashMap<String, NativeDeck>>,
}

pub struct NativeDeck {
    pub path: String,
    /// The archive, when the deck has one.
    ///
    /// None for a format that is not a ZIP: a legacy binary .ppt is a CFB and an .odp
    /// is a ZIP but is read by the new parser from its raw bytes, not part by part.
    /// Those decks are still registered so that deck://<id>/raw can stream them; they
    /// simply have no parts to serve over pptx://.
    pub vfs: Option<zip_vfs::ZipVfs>,
}

impl AppState {
    pub fn new(pending: Option<String>) -> Self {
        Self {
            pending_open_path: Mutex::new(pending),
            native_decks: Mutex::new(std::collections::HashMap::new()),
        }
    }

    /// Whether a deck path was passed on the command line and is still unclaimed.
    ///
    /// Startup reads this to decide whether a launch that asked to stay hidden still
    /// has to show a window: the shell only passes a path because the user asked for
    /// that file, and opening it into a hidden window looks like nothing happened.
    pub fn has_pending_open(&self) -> bool {
        self.pending_open_path
            .lock()
            .map(|slot| slot.is_some())
            .unwrap_or(false)
    }
}

fn err(code: &str, message: impl Into<String>) -> AppErrorPayload {
    AppErrorPayload {
        code: code.to_string(),
        message: message.into(),
        detail: None,
    }
}

// ------------------------------------------------------------------ decks

#[tauri::command]
pub fn probe(path: String) -> ProbeResult {
    let p = std::path::Path::new(&path);
    let Ok(meta) = std::fs::metadata(p) else {
        return ProbeResult::err("missing", "文件不存在");
    };
    let format = crate::detect::detect(p);
    if format.kind == DeckKind::Unsupported {
        return ProbeResult::err(
            "unsupported",
            format.reason.clone().unwrap_or_else(|| "不支持的文件".into()),
        );
    }
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0);
    ProbeResult::ok(ProbeOk {
        format,
        bytes: meta.len(),
        mtime_ms,
    })
}

/// Emit a conversion progress event.
///
/// The UI shows a progress bar from these; without them the bar sits at whatever it
/// started with, which reads as a hang on a slow conversion.
fn emit_progress(app: &AppHandle, stage: ConvertStage, ratio: f64, message: &str, deck_id: &str) {
    let _ = app.emit(
        "deck:progress",
        ConvertProgress {
            deck_id: deck_id.to_string(),
            stage,
            ratio,
            message: message.to_string(),
        },
    );
}

/// Open a PDF.
///
/// This used to be the LibreOffice pipeline: it converted a legacy deck to PDF and
/// cached the result. That pipeline is gone, but one thing it did was never conversion
/// at all — a PDF was simply copied into the cache so the deck:// route could serve it
/// from the same layout every other deck uses.
///
/// So the command survives, narrowed to that one job. Dropping it entirely would have
/// taken PDF support with it, and tauri.conf.json still registers .pdf as a file this
/// app opens: a double-click would have started the app and then done nothing, which is
/// the hardest kind of failure to diagnose.
///
/// Everything else is refused with a message that says what to do instead. A silent
/// failure here is what the old engine-download prompt existed to paper over.
#[tauri::command]
pub async fn open(app: AppHandle, path: String) -> OpenResult {
    let worker_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || open_pdf(&worker_app, &path)).await;

    match result {
        Ok(Ok(info)) => OpenResult::ok(info),
        Ok(Err(message)) => OpenResult::err("open-failed", message),
        Err(err) => OpenResult::err("open-failed", format!("打开任务异常结束：{err}")),
    }
}

/// Copy a PDF into the deck cache and describe it.
///
/// The only format this accepts. A legacy .ppt/.doc/.xls and an .odp/.otp all reach
/// here when the native paths decline them, and every one of them needs a converter
/// this build no longer has.
fn open_pdf(app: &AppHandle, path: &str) -> Result<DeckInfo, String> {
    let source = std::path::Path::new(path);
    let meta = std::fs::metadata(source).map_err(|err| match err.kind() {
        std::io::ErrorKind::NotFound => format!("文件不存在：{}", source.display()),
        std::io::ErrorKind::PermissionDenied => format!("没有读取权限：{}", source.display()),
        _ => format!("无法读取文件：{err}"),
    })?;
    if !meta.is_file() {
        return Err(format!("不是一个文件：{}", source.display()));
    }
    if meta.len() == 0 {
        return Err("文件是空的".to_string());
    }

    let format = crate::detect::detect(source);
    if format.kind != DeckKind::Pdf {
        // The guidance matters more than the diagnosis: the user has a file this app
        // can no longer open, and the only way forward is to re-save it.
        return Err(match format.kind {
            DeckKind::LegacyPpt | DeckKind::Odp => {
                "此格式需要转换才能打开，请用 PowerPoint 或 WPS 另存为 .pptx 后再试".to_string()
            }
            DeckKind::LegacyDoc => {
                "此格式需要转换才能打开，请用 Word 或 WPS 另存为 .docx 后再试".to_string()
            }
            DeckKind::LegacySheet => {
                "此格式需要转换才能打开，请用 Excel 或 WPS 另存为 .xlsx 后再试".to_string()
            }
            DeckKind::EncryptedOoxml => {
                "这个文件已加密，请先在 PowerPoint 中取消密码保护后再打开".to_string()
            }
            _ => format
                .reason
                .clone()
                .unwrap_or_else(|| "此格式无法直接打开".to_string()),
        });
    }

    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|delta| delta.as_millis() as f64)
        .unwrap_or(0.0);
    let deck_id = crate::deck_id::deck_id_for(&crate::deck_id::SourceKey {
        path,
        bytes: meta.len(),
        mtime_ms,
    });

    let cache_root = crate::paths::cache_dir(app);
    crate::paths::ensure_dir(&cache_root).map_err(|err| format!("无法创建缓存目录：{err}"))?;
    let cache_dir = crate::deck_id::cache_dir_for(&cache_root, &deck_id);
    crate::paths::ensure_dir(&cache_dir).map_err(|err| format!("无法创建缓存目录：{err}"))?;
    let pdf_path = crate::deck_id::pdf_path_for(&cache_root, &deck_id);

    // Copying rather than linking keeps one layout for every format, which is what the
    // deck:// route assumes.
    std::fs::copy(source, &pdf_path).map_err(|err| format!("无法读取 PDF：{err}"))?;

    Ok(DeckInfo {
        deck_id,
        source_path: path.to_string(),
        source_bytes: meta.len(),
        source_mtime_ms: mtime_ms,
        format,
        page_count: 0,
        page_sizes: Vec::new(),
        engine: EngineId::None,
        engine_path: String::new(),
        convert_ms: 0.0,
        cached: false,
        mixed_aspect: false,
        warnings: Vec::new(),
    })
}
/// Open an OOXML file natively: a presentation, or a Word document.
///
/// Both are ZIP containers served through the same pptx:// scheme, so a .docx
/// needs no second protocol and no conversion. What differs is only what the
/// renderer does with the parts: a deck indexes its slides, a document reads
/// word/document.xml and paginates it itself.
///
/// A legacy binary .doc is a CFB, not a ZIP, so detect() never reports it as
/// OoxmlDocument and this returns None: it still goes through the engine.
///
/// Asynchronous, with the work on a blocking thread, for two reasons. This command emits
/// a staged-progress event per step, and a synchronous command lets Tauri dispatch the
/// reply before the queued events, so the renderer could see the open finish before it
/// saw the stages that led there. And indexing a large deck reads and inflates real
/// files, which has no business running on the GUI thread.
///
/// Only the AppHandle crosses into the blocking closure. `State` borrows the app and
/// cannot be moved, and the registry inside it is a Mutex, which is not Clone; the
/// closure therefore resolves the state itself, the way protocol.rs does.
#[tauri::command]
pub async fn open_native(app: AppHandle, path: String) -> Option<NativeOpenResult> {
    tauri::async_runtime::spawn_blocking(move || open_native_blocking(&app, &path))
        .await
        .ok()
        .flatten()
}

/// The blocking half of open_native.
///
/// Resolves the deck registry from the handle, so it can run off the GUI thread without
/// borrowing the app state across the thread boundary.
fn open_native_blocking(app: &AppHandle, path: &str) -> Option<NativeOpenResult> {
    let p = std::path::Path::new(path);
    let format = crate::detect::detect(p);
    // Reported by path rather than deck id: the id does not exist yet, and the caller
    // filters on the path it passed in.
    open_progress::emit(app, path, open_progress::OpenStage::Probe);

    // Which formats this accepts.
    //
    // The OOXML two are read part by part below. LegacyPpt and Odp are accepted only so
    // that they can be streamed whole over deck://<id>/raw: the new WASM parser reads a
    // complete file, not an archive, so it needs the bytes rather than the vfs. Registering
    // them here is what gives them a deck id and a URL; without it the caller had no way to
    // reach a file it had just opened.
    //
    // LegacyPpt covers .ppt/.pps/.pot because detect() reports every unrecognised CFB as
    // LegacyPpt, and those three are the only CFB presentations there are. Odp is the ZIP
    // OpenDocument presentation; .otp is a template, which detect() reports as Odp too.
    let ooxml = matches!(
        format.kind,
        DeckKind::OoxmlPresentation | DeckKind::OoxmlDocument
    );
    let raw_only = matches!(format.kind, DeckKind::LegacyPpt | DeckKind::Odp);
    if !ooxml && !raw_only {
        return None;
    }

    // A raw-only deck has no archive to open. Everything below that reads parts is skipped
    // for it; it is registered with its path and nothing else.
    let vfs = if ooxml {
        let opened = zip_vfs::ZipVfs::open(p).ok()?;
        // The central directory is indexed by now, which is real work that finished.
        open_progress::emit(app, path, open_progress::OpenStage::Archive);
        Some(opened)
    } else {
        None
    };

    // Which main part the archive holds decides how it is read, not the extension:
    // a ZIP named .docx that carries ppt/presentation.xml is a presentation, and
    // treating it as a document would render nothing at all.
    //
    // A raw-only deck has no index to build: it is not an archive, and the parser that
    // will read it works from the whole file. It reports no slides here on purpose,
    // because this command's slide list is the renderer's part paths, and there are none.
    let (slide_paths, slide_size, has_macros) = match vfs.as_ref() {
        None => (Vec::new(), a4_size(), false),
        Some(vfs) if is_word_document(vfs) => {
            // A Word document has no slides. Its page size lives in word/document.xml,
            // which the renderer reads itself, so the value here is only a placeholder
            // for a caller that has not looked yet: A4 at 96 DPI.
            (Vec::new(), a4_size(), vfs.has(WORD_MACRO_PART))
        }
        Some(vfs) => {
            let index = index_parse::build_presentation_index(vfs)?;
            // presentation.xml and its rels have been resolved into a slide list.
            open_progress::emit(app, path, open_progress::OpenStage::Index);
            (
                index.slides.iter().map(|s| s.path.clone()).collect(),
                index.slide_size,
                index.has_macros,
            )
        }
    };

    // The id keys the annotation file, so it has to be the same for the same file
    // across sessions. A random id meant annotations were written under one name and
    // looked up under another, which loses them on the next launch or on a switch to
    // compatible mode and back.
    let meta = std::fs::metadata(p).ok()?;
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0);
    let deck_id = deck_id::deck_id_for(&deck_id::SourceKey {
        path,
        bytes: meta.len(),
        mtime_ms,
    });

    let result = NativeOpenResult {
        deck_id: deck_id.clone(),
        slide_paths,
        slide_size,
        has_macros,
    };

    let state = app.state::<AppState>();
    if let Ok(mut registry) = state.native_decks.lock() {
        registry.insert(
            deck_id,
            NativeDeck {
                path: path.to_string(),
                vfs,
            },
        );
    }
    // No Ready event here on purpose. The shell side is done, but the renderer still has
    // to transfer and parse the archive, so announcing "完成" now would claim the open had
    // finished while the longest step had not started. The renderer emits Ready itself
    // once the deck is actually on screen.
    Some(result)
}

/// The URL a deck's original file is streamed from.
///
/// Separate from deck_url, which serves a converted PDF. A deck opened by the WASM parser
/// is never converted, so this is the only URL it has.
#[tauri::command]
pub fn deck_raw_url(deck_id: String) -> String {
    format!("http://deck.localhost/{deck_id}/raw")
}

/// Open a spreadsheet natively: .xls, .xlsx, .xlsb, .ods or a delimited text table.
///
/// Separate from open_native because a spreadsheet is not served over pptx://: there is
/// no part for the renderer to parse, and no page to index. calamine reads the workbook
/// here and the model crosses IPC once, which is why the call carries a window rather
/// than a whole sheet.
///
/// sheet names the tab to return, and is also how the renderer switches tabs without
/// reopening the file. first_row and row_count slice a large sheet: a million-row sheet
/// returned whole would be hundreds of megabytes to draw one screenful.
#[tauri::command]
pub async fn open_spreadsheet(
    path: String,
    sheet: Option<String>,
    first_row: Option<u32>,
    row_count: Option<u32>,
) -> Result<crate::spreadsheet::SpreadsheetModel, String> {
    let request = crate::spreadsheet::SheetRequest {
        sheet,
        first_row: first_row.unwrap_or(0),
        row_count: row_count.unwrap_or(0),
    };
    // calamine is synchronous and can take a moment on a large workbook, so the work
    // runs off the async runtime's thread rather than blocking the IPC responder.
    tauri::async_runtime::spawn_blocking(move || {
        crate::spreadsheet::open_spreadsheet(std::path::Path::new(&path), &request)
    })
    .await
    .map_err(|err| format!("表格解析失败：{err}"))?
}

#[tauri::command]
pub fn close_deck(state: State<'_, AppState>, deck_id: String) {
    if let Ok(mut decks) = state.native_decks.lock() {
        decks.remove(&deck_id);
    }
}

#[tauri::command]
pub fn report_metrics(
    _deck_id: String,
    _page_count: u32,
    _page_sizes: Vec<PageSize>,
) -> Option<DeckInfo> {
    None
}


/// Pick an image to use as the home page's art.
///
/// Async for the same reason as pick_file: the dialog is modal and pumps its own
/// message loop, so calling it on the main thread freezes the window.
#[tauri::command]
pub async fn pick_image(app: AppHandle) -> Option<String> {
    let parent = app.get_webview_window("main");
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new()
            .add_filter("图片", &["png", "jpg", "jpeg", "webp", "gif", "bmp"]);
        if let Some(parent) = parent.as_ref() {
            dialog = dialog.set_parent(parent);
        }
        dialog.pick_file().map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

/// Pick a local .html file to use as the home page.
#[tauri::command]
pub async fn pick_home_html(app: AppHandle) -> Option<String> {
    let parent = app.get_webview_window("main");
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().add_filter("网页", &["html", "htm"]);
        if let Some(parent) = parent.as_ref() {
            dialog = dialog.set_parent(parent);
        }
        dialog.pick_file().map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}
/// Open the file picker, optionally narrowed to one kind of document.
///
/// Async because the Windows dialog is modal and pumps its own message loop: called
/// synchronously on the main thread it blocks the event loop, and the window stops
/// repainting for as long as the dialog is open.
///
/// `category` is what the home page's format cards pass, so clicking the XLS card
/// offers only spreadsheets instead of every supported file.
#[tauri::command]
pub async fn pick_file(app: AppHandle, category: Option<String>) -> Option<String> {
    let parent = app.get_webview_window("main");
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new();
        if let Some(parent) = parent.as_ref() {
            dialog = dialog.set_parent(parent);
        }
        dialog = match category.as_deref() {
            Some("ppt") => {
                dialog.add_filter("演示文稿", &["pptx", "pptm", "ppsx", "pps", "ppt", "odp"])
            }
            Some("pdf") => dialog.add_filter("PDF", &["pdf"]),
            Some("docx") => dialog.add_filter("文档", &["docx", "doc", "docm", "dotx"]),
            Some("xls") => dialog.add_filter("表格", &["xlsx", "xls", "xlsm", "csv"]),
            _ => dialog.add_filter(
                "教学文档",
                &[
                    "pptx", "pptm", "ppsx", "pps", "ppt", "odp", "pdf", "docx", "doc", "xlsx",
                    "xls", "csv",
                ],
            ),
        };
        dialog.pick_file().map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

// ------------------------------------------------------------------ urls

#[tauri::command]
pub fn deck_url(deck_id: String) -> String {
    // Windows serves custom schemes over http on a .localhost host; this is the shape
    // the spike verified end to end.
    format!("http://deck.localhost/{deck_id}/deck.pdf")
}

#[tauri::command]
pub fn pptx_url(deck_id: String, part_path: String) -> String {
    format!("http://pptx.localhost/{deck_id}/{part_path}")
}

// ------------------------------------------------------------------ playback

#[tauri::command]
pub fn enter_playback(app: AppHandle, _deck_id: String, _page_index: u32) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("no window".into());
    };
    // The size the window has now is the one to come back to. Captured before the
    // transition, because after it starts there is no way to recover it.
    window_state::capture_normal(&window);
    window_state::suspend();
    window.set_fullscreen(true).map_err(|e| e.to_string())?;
    PRESENTING.store(true, Ordering::SeqCst);
    emit_window_state(&app);
    emit_play_state(&app);
    Ok(())
}

#[tauri::command]
pub async fn exit_playback(app: AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("no window".into());
    };
    // Tell the renderer first and keep the window fullscreen for the exit motion. Turning
    // fullscreen off here made the 220ms shrink happen after the window had already changed
    // size, which read as a jump in the main window instead of an exit on the show surface.
    PRESENTING.store(false, Ordering::SeqCst);
    emit_play_state(&app);
    let settle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(std::time::Duration::from_millis(230));
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_fullscreen(false);
        }
        settle_geometry(&settle);
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Exit the app, after the renderer has settled anything it was holding.
///
/// Called in answer to the app:close-request the window emits when a close would really
/// end the process. The renderer uses that interval to save or discard annotations that
/// only exist in memory, then calls this.
///
/// The flag is set first so the resulting CloseRequested does not ask again: without it
/// the close handler would re-emit the request and the app could never exit.
#[tauri::command]
pub fn exit_app(app: AppHandle) {
    crate::CLOSE_CONFIRMED.store(true, std::sync::atomic::Ordering::SeqCst);
    app.exit(0);
}

/// Go fullscreen without starting a show.
///
/// Separate from enter_playback on purpose: that one also flips the app into presentation
/// mode, which replaces the whole window with the playback page. A reader who only wants
/// more room for their document wants the window to grow, not the reader to be swapped out
/// from under them.
#[tauri::command]
pub fn set_fullscreen(app: AppHandle, on: bool) -> Result<bool, String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("no window".into());
    };
    if on {
        window_state::capture_normal(&window);
        window_state::suspend();
    }
    window.set_fullscreen(on).map_err(|e| e.to_string())?;
    if !on {
        settle_geometry(&app);
    }
    emit_window_state(&app);
    window.is_fullscreen().map_err(|e| e.to_string())
}

/// Whether the window is currently fullscreen.
#[tauri::command]
pub fn is_fullscreen(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|w| w.is_fullscreen().ok())
        .unwrap_or(false)
}

/// Put the window back to the default size and remember that.
///
/// The renderer calls this from the settings sheet when a window has been left somewhere
/// unusable. Refused while fullscreen, where the size on screen is not the size being reset.
/// Current logical window geometry for the "take current value" buttons.
#[tauri::command]
pub fn get_current_window_geometry(app: AppHandle) -> Result<WindowState, String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("no window".into());
    };
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    if !scale.is_finite() || scale <= 0.0 {
        return Err("invalid window scale".into());
    }
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let logical = size.to_logical::<f64>(scale);
    let position = window.outer_position().ok().map(|p| p.to_logical::<f64>(scale));
    Ok(WindowState {
        width: logical.width.round().max(0.0) as u32,
        height: logical.height.round().max(0.0) as u32,
        x: position.map(|p| p.x.round() as i32),
        y: position.map(|p| p.y.round() as i32),
        maximized: window.is_maximized().unwrap_or(false),
    })
}

/// Minimize after the renderer has settled any unsaved changes.
#[tauri::command]
pub fn minimize_window(app: AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("no window".into());
    };
    window.minimize().map_err(|e| e.to_string())
}

/// Bring a minimized or tray-hidden window back before asking about unsaved changes.
#[tauri::command]
pub fn restore_window(app: AppHandle) -> Result<(), String> {
    // A tray-hidden window is not minimised, so unminimize alone left it invisible and the
    // unsaved prompt only appeared after the user manually opened the window again.
    crate::reveal_main_window(&app);
    Ok(())
}

/// Hide the main window to the system tray after the renderer has handled the close flow.
#[tauri::command]
pub fn hide_to_tray(app: AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("no window".into());
    };
    window.hide().map_err(|e| e.to_string())?;
    window_state::note_minimized(true);
    emit_window_state(&app);
    Ok(())
}

#[tauri::command]
pub fn reset_window_layout(app: AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("no window".into());
    };
    window_state::reset(&window)?;
    window_state::resume();
    window_state::schedule_save(&app);
    Ok(())
}

/// Note that a file was opened, for the home page's history.
///
/// Recorded here rather than by the renderer patching settings, because the file is only
/// worth remembering once it actually opened, and this keeps the de-duplication and the
/// cap in one place instead of in whichever page happened to finish last.
#[tauri::command]
pub fn record_recent_file(app: AppHandle, path: String) -> Vec<String> {
    let normalise = |value: &str| value.replace('\\', "/").to_lowercase();
    let wanted = normalise(&path);
    let current = settings::load(&app);
    let mut list: Vec<String> = current
        .recent_files
        .into_iter()
        .filter(|entry| normalise(entry) != wanted)
        .collect();
    // Cloned: the original path is still needed below for the Windows shell call.
    list.insert(0, path.clone());
    // Twenty is more than the home page shows and still a short list to rewrite.
    list.truncate(20);
    let saved = settings::save(
        &app,
        SettingsPatch {
            recent_files: Some(list),
            ..Default::default()
        },
    );
    if let Ok(saved) = &saved {
        let _ = app.emit("settings:changed", saved);
    }
    // Also register the file with the Windows shell: Recent Items and the taskbar Jump List.
    // Called here because this is the one point every successful open goes through.
    crate::recent_docs::note_recent_document(&path);
    saved.map(|s| s.recent_files).unwrap_or_else(|_| settings::load(&app).recent_files)
}

/// Open a document in WPS Office.
///
/// The program is found by WPS itself (see `wps`), never by the shell's association: an
/// association that points back at LuoCast reopened LuoCast, and a launch failure used to
/// be swallowed so the button did nothing. A failure is a value, so the UI can say what
/// went wrong.
#[tauri::command]
pub fn open_in_wps(app: AppHandle, path: String) -> crate::wps::WpsLaunch {
    let configured = settings::load(&app).wps_path;
    let kind = crate::types::DocumentKind::from_path(&path);
    crate::wps::launch(std::path::Path::new(&path), kind, &configured)
}

/// Let the user point at their WPS executable, for an install the probe cannot find.
#[tauri::command]
pub async fn pick_wps_executable(app: AppHandle) -> Option<String> {
    let parent = app.get_webview_window("main");
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().add_filter("WPS 程序", &["exe"]);
        if let Some(parent) = parent.as_ref() {
            dialog = dialog.set_parent(parent);
        }
        dialog.pick_file().map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

/// The result of the last update check, without running a new one.
#[tauri::command]
pub fn get_update_status() -> crate::updater::UpdateStatus {
    crate::updater::last()
}

/// Ask whether a newer release exists.
///
/// Runs off the async runtime's thread: the call blocks on a network round trip, and
/// blocking the IPC responder for it would freeze the settings sheet that asked.
#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> crate::updater::UpdateStatus {
    let settings = settings::load(&app);
    let mirror = settings.update_mirror.clone();
    let current = crate::APP_VERSION.to_string();
    tauri::async_runtime::spawn_blocking(move || crate::updater::check(&current, &mirror))
        .await
        .unwrap_or_else(|_| crate::updater::last())
}

/// Open the release page for the newest version.
#[tauri::command]
pub fn open_update_page(_app: AppHandle) -> Result<(), String> {
    let status = crate::updater::last();
    if !status.error.is_empty() && status.url.is_empty() {
        return Err(status.error);
    }
    opener::open(&status.url).map_err(|e| e.to_string())
}

/// Open a file with whatever program the system associates with it.
///
/// Used by the "open with WPS" button: the association is the user's choice, and picking
/// a program by name would guess at an installation path. The path has to exist, because
/// this is handed to the shell.
#[tauri::command]
pub fn open_path_externally(path: String) -> Result<(), String> {
    let target = std::path::Path::new(&path);
    if !target.is_file() {
        return Err("文件不存在".into());
    }
    opener::open(target).map_err(|e| e.to_string())
}

/// Tell the UI whether a show is active.
pub fn emit_play_state(app: &AppHandle) {
    // A show is what the presenter started, not what the window happens to be doing.
    let _ = app.emit(
        "play:state",
        PlayState {
            active: presentation_active(),
        },
    );
    emit_window_state(app);
}

/// Tell the UI how the window is behaving, separately from whether a show is running.
///
/// The floating ball's fullscreen button needs the window state; the app's mode switch
/// needs the presentation state. Reporting one as the other is what made leaving
/// fullscreen end a show.
pub fn emit_window_state(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = app.emit(
        "window:state",
        WindowStateEvent {
            fullscreen: window.is_fullscreen().unwrap_or(false),
            maximized: window.is_maximized().unwrap_or(false),
            minimized: window.is_minimized().unwrap_or(false),
            hidden: !window.is_visible().unwrap_or(true),
        },
    );
}

// ------------------------------------------------------------------ ink

#[tauri::command]
pub fn load_ink(app: AppHandle, deck_id: String) -> Vec<InkPage> {
    ink::load(&app, &deck_id)
}

#[tauri::command]
pub fn save_ink(app: AppHandle, deck_id: String, pages: Vec<InkPage>) -> Result<(), String> {
    ink::save(&app, &deck_id, &pages)
}

// ------------------------------------------------------------------ settings

#[tauri::command]
pub fn get_settings(app: AppHandle) -> AppSettings {
    settings::load(&app)
}

#[tauri::command]
pub fn set_settings(app: AppHandle, patch: SettingsPatch) -> Result<AppSettings, String> {
    // Captured before the patch is consumed: whether this call is what changed the fixed-window
    // preference decides whether the window has to be resized now.
    let touches_fixed_window = patch.fixed_window_size.is_some();
    let touches_autostart = patch.autostart.is_some();
    let saved = settings::save(&app, patch)?;
    if touches_autostart {
        if let Err(error) = apply_autostart(&app, saved.autostart) {
            crate::logln!("[autostart] could not apply saved setting: {error}");
        }
    }
    // The window event handler and the reset control read the fixed size from memory, so the
    // cache has to follow every save rather than only the ones made at startup.
    window_state::set_fixed_size(saved.fixed_window_size);
    if touches_fixed_window && saved.fixed_window_size.enabled {
        // Enabling a fixed size and having nothing happen until the next launch reads as a
        // broken switch. Applied through window_state so the resize it causes is not recorded
        // as a size the user chose.
        if let Some(window) = app.get_webview_window("main") {
            if window_state::apply_fixed_now(&window, saved.fixed_window_size) {
                window_state::resume_after_apply(&app);
            }
        }
    }
    // The theme colour and the home page text are painted by the renderer, and the
    // settings sheet is not the only thing that can change them. Announcing the saved
    // state keeps every surface agreeing without each one having to poll.
    let _ = app.emit("settings:changed", &saved);
    Ok(saved)
}

#[tauri::command]
pub fn bootstrap(app: AppHandle, state: State<'_, AppState>) -> BootstrapInfo {
    let pending = state
        .pending_open_path
        .lock()
        .ok()
        .and_then(|mut slot| slot.take());
    let fullscreen = app
        .get_webview_window("main")
        .and_then(|w| w.is_fullscreen().ok())
        .unwrap_or(false);
    BootstrapInfo {
        settings: settings::load(&app),
        pending_open_path: pending,
        fullscreen,
        data_root: paths::data_root_info(&app),
    }
}

/// Where this launch is keeping its data.
///
/// A separate command from bootstrap because bootstrap consumes the pending open path: asking
/// it again from the settings sheet would swallow a file the user asked to open.
#[tauri::command]
pub fn get_data_root(app: AppHandle) -> DataRootInfo {
    paths::data_root_info(&app)
}

// ------------------------------------------------------------------ shell

#[tauri::command]
pub fn open_log() -> Result<(), String> {
    let Some(path) = crate::log::log_path() else {
        return Err("没有日志文件".into());
    };
    opener::open(path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reveal_cache(app: AppHandle) -> Result<(), String> {
    let dir = paths::cache_dir(&app);
    let _ = paths::ensure_dir(&dir);
    opener::open(dir).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_cache(app: AppHandle) -> Result<(), String> {
    deck_id::clear_cache_dir(&paths::cache_dir(&app))
}

/// Open a URL in the user's default browser.
///
/// The renderer cannot do this itself: a window.open() is blocked by the CSP, and
/// navigating the webview would replace the app with a web page. The opener crate is
/// already a dependency for the log file and the cache folder, so this reuses it.
///
/// The scheme is checked here rather than trusted from the caller. opener::open hands
/// its argument to the operating system, so a "file:" or an arbitrary scheme would let
/// the UI launch a local program; the only thing the UI needs is an http(s) address.
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if !lower.starts_with("https://") && !lower.starts_with("http://") {
        return Err("只支持 http 或 https 链接".into());
    }
    opener::open(&url).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn report_ready(app: AppHandle) -> Result<(), String> {
    crate::logln!("[startup] renderer ready");
    let _ = app.emit("app:ready", ());
    Ok(())
}

// ------------------------------------------------------------------ startup

/// Whether the app is registered to start with the system.
///
/// The registration is the source of truth, not the settings file: the user can turn
/// the entry off in Task Manager, and a checkbox that then still reads "on" would be
/// lying about the machine it is running on.
#[tauri::command]
pub fn get_autostart(app: AppHandle) -> bool {
    autostart_enabled(&app)
}

/// Register or unregister the login entry, returning the state that is now in effect.
///
/// Returning the observed state rather than the requested one means a refused write
/// (a locked-down machine, a policy block) shows up in the UI as a checkbox that did
/// not move, instead of one that claims a preload that will never happen.
///
/// The same value is mirrored into settings, because settings is what the settings UI
/// reads back at startup: the registration alone would leave that checkbox showing
/// whatever was last saved, which is a different answer after the user edits the entry
/// in Task Manager.
#[tauri::command]
pub fn set_autostart(app: AppHandle, enabled: bool) -> bool {
    set_autostart_state(&app, enabled)
}

/// Write the registration, mirror the result into settings, and report what took.
///
/// Shared by the command and the tray checkbox so the two cannot disagree: whichever
/// one flips the switch, the settings file the UI reads at startup ends up carrying the
/// state that is actually registered.
pub fn set_autostart_state(app: &AppHandle, enabled: bool) -> bool {
    if let Err(err) = apply_autostart(app, enabled) {
        crate::logln!("[autostart] could not set {enabled}: {err}");
    }
    let actual = autostart_enabled(app);
    if let Err(error) = settings::save(
        app,
        SettingsPatch {
            autostart: Some(actual),
            ..Default::default()
        },
    ) {
        crate::logln!("[settings] autostart save failed: {error}");
    }
    crate::logln!("[autostart] requested {enabled}, now {actual}");
    actual
}

/// Read the autostart registration. An unavailable plugin reads as "off".
pub fn autostart_enabled(app: &AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// Write the autostart registration.
///
/// The error is returned rather than swallowed so both callers can decide: the command
/// logs it and reports the real state, the tray logs it and re-syncs its tick.
pub fn apply_autostart(app: &AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let manager = app.autolaunch();
    if enabled {
        manager.enable().map_err(|e| e.to_string())
    } else {
        manager.disable().map_err(|e| e.to_string())
    }
}


#[cfg(test)]
mod native_open_tests {
    use super::*;
    use crate::zip_vfs::test_zip::{build, Fixture};

    fn open(entries: &[Fixture]) -> (tempfile::TempDir, zip_vfs::ZipVfs) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file");
        std::fs::write(&path, build(entries)).unwrap();
        (dir, zip_vfs::ZipVfs::open(&path).unwrap())
    }

    #[test]
    fn an_archive_with_word_document_xml_is_a_document() {
        let (_d, vfs) = open(&[Fixture::stored("word/document.xml", b"<w:document/>")]);
        assert!(is_word_document(&vfs));
    }

    #[test]
    fn a_presentation_archive_is_not_a_document() {
        let (_d, vfs) = open(&[Fixture::stored("ppt/presentation.xml", b"<p:presentation/>")]);
        assert!(!is_word_document(&vfs));
    }

    #[test]
    fn the_decision_follows_the_contents_not_the_extension() {
        // Both formats are ZIPs and a file can be renamed; what it holds decides.
        let (_d, vfs) = open(&[
            Fixture::stored("word/document.xml", b"<w:document/>"),
            Fixture::stored("ppt/presentation.xml", b"<p:presentation/>"),
        ]);
        assert!(is_word_document(&vfs));
    }

    #[test]
    fn a_document_is_reported_at_a4_until_the_renderer_reads_its_page_size() {
        let size = a4_size();
        // A4 is 210x297mm, which is 794x1123 px at 96 DPI.
        assert!((size.width - 794.0).abs() < 1.0);
        assert!((size.height - 1123.0).abs() < 1.0);
    }
}


