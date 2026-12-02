//! Types shared by every module and mirrored to the renderer over IPC.
//!
//! These match src/shared/types.ts field for field, because the React code is not
//! being rewritten: it still expects the same shapes it got from Electron.

use serde::{Deserialize, Serialize};

/// What the file actually is, decided by content rather than by extension.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DeckKind {
    OoxmlPresentation,
    Odp,
    LegacyPpt,
    EncryptedOoxml,
    /// Word documents. A .docx is rendered natively through the same pptx:// part
    /// scheme a deck uses; only the legacy binary .doc needs the engine.
    OoxmlDocument,
    LegacyDoc,
    /// Spreadsheets, converted through Calc.
    OoxmlSheet,
    LegacySheet,
    Pdf,
    Unsupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ContainerKind {
    Zip,
    Cfb,
    Pdf,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EngineId {
    Com,
    Libreoffice,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatInfo {
    pub kind: DeckKind,
    pub container: ContainerKind,
    /// Lower-case extension without the dot, as found on disk.
    pub declared_ext: String,
    /// True when the content disagrees with the declared extension.
    pub ext_mismatch: bool,
    pub encrypted: bool,
    /// Short human readable label, e.g. "PPTX" or "PPT".
    pub label: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSize {
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckInfo {
    pub deck_id: String,
    pub source_path: String,
    pub source_bytes: u64,
    pub source_mtime_ms: f64,
    pub format: FormatInfo,
    pub page_count: u32,
    pub page_sizes: Vec<PageSize>,
    pub engine: EngineId,
    pub engine_path: String,
    pub convert_ms: f64,
    pub cached: bool,
    pub mixed_aspect: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConvertStage {
    Probe,
    Convert,
    Parse,
    Done,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertProgress {
    pub deck_id: String,
    pub stage: ConvertStage,
    /// 0..1, best effort.
    pub ratio: f64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub cache_budget_mb: u32,
    pub recent_files: Vec<String>,
    pub enable_transitions: bool,
    pub nav_button_position: NavPosition,
    pub keep_toolbar_in_ink_mode: bool,
    pub ink_on_exit: InkOnExit,
    /// Per-category view and toolbar, so a document reads and a deck presents.
    pub bindings: Bindings,
    /// Start with Windows to preload the webview.
    pub autostart: bool,
    /// The accent colour the whole UI derives from.
    pub theme_color: String,
    /// What the reading column's paper sits on.
    pub reader_background: ReaderBackground,
    /// Used when `reader_background` is Custom.
    pub reader_background_custom: String,
    /// A colour for the floating ball alone. Empty means it follows the theme.
    pub toolbar_theme_color: String,
    /// Contact size, in CSS pixels, at which a touch counts as a palm rather than a finger.
    ///
    /// Configurable because "a hand resting on the screen" is a different size on a 55-inch
    /// classroom panel and on a 13-inch tablet.
    pub palm_threshold: u32,
    /// How large the interface text is. 13 / 14 / 16 px.
    pub ui_font_size: UiFontSize,
    /// When the bottom toolbar gets out of the way during a show.
    pub toolbar_auto_hide: AutoHideConfig,
    /// When the side paging buttons get out of the way during a show.
    pub side_nav_auto_hide: AutoHideConfig,
    /// The home page: what it says, what it shows, and whether it is the user's own HTML.
    pub home: HomeConfig,
    /// Which engine renders PPTX slides.
    ///
    /// Defaults to the built-in one. The react-pptx engine is opt-in because it still
    /// drops run highlights and has not been checked against a real deck page by page;
    /// making it the default would hand every user those gaps unasked.
    pub pptx_engine: PptxEngine,
    /// Where the window was and how big it was when it last closed.
    pub window: WindowState,
}

/// The window geometry to reopen with.
///
/// Position is optional because the first launch has none, and because a remembered position
/// can become invalid — the monitor it was on may be gone. The size is kept separately so a
/// bad position does not throw away a good size.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub width: u32,
    pub height: u32,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub maximized: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        // Matches the declared window, so a settings file written before this field existed
        // reopens at the same size the app has always used.
        Self {
            width: DEFAULT_WINDOW_WIDTH,
            height: DEFAULT_WINDOW_HEIGHT,
            x: None,
            y: None,
            maximized: false,
        }
    }
}

/// The smallest window worth restoring. Below this the stored value is treated as corrupt
/// rather than obeyed.
///
/// 480x360 is small enough to sit beside a document on a laptop screen without the window
/// taking the whole display, which is the case this used to refuse. The layout was checked at
/// this size: the reading column reflows and the toolbars overlap the page rather than
/// squeezing it, so nothing is cut off. It must match minWidth/minHeight in tauri.conf.json,
/// because the window manager and this check both enforce a floor and the lower of the two
/// wins in practice.
pub const MIN_WINDOW_WIDTH: u32 = 480;
pub const MIN_WINDOW_HEIGHT: u32 = 360;

/// What the reading column's backdrop is.
///
/// A document is white paper. Putting it on near-black is the most fatiguing pairing there
/// is, and it is what a classroom projector shows worst, so the default follows the accent
/// instead and the other options are there for people who want them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReaderBackground {
    /// Tinted by the accent colour.
    FollowTheme,
    /// A neutral, slightly warm grey.
    Grey,
    White,
    /// For a dark room.
    Night,
    /// Whatever `reader_background_custom` says.
    Custom,
}

impl Default for ReaderBackground {
    fn default() -> Self {
        Self::FollowTheme
    }
}

/// How large the interface text is.
///
/// The default is the size the app has always used, so an existing settings file keeps
/// looking the same. A classroom projector is read from the back of a room and a 13-inch
/// laptop is read from 50 cm, and one size cannot serve both.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UiFontSize {
    Small,
    Normal,
    Large,
}

impl Default for UiFontSize {
    fn default() -> Self {
        Self::Normal
    }
}

/// The size a first launch opens at.
///
/// 1100x720 fits a 1366x768 laptop at 150% scaling, where the old 1280x820 did not, and
/// leaves enough room for the reading column to show a page at a comfortable width. It must
/// match the window declared in tauri.conf.json: this is what a settings file written before
/// the field existed falls back to.
pub const DEFAULT_WINDOW_WIDTH: u32 = 1100;
pub const DEFAULT_WINDOW_HEIGHT: u32 = 720;

/// How the home page is built and what it shows.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeConfig {
    /// "builtin" renders the app's own page; "custom-html" renders the user's file.
    pub mode: HomeMode,
    pub title: String,
    pub subtitle: String,
    /// Empty means the built-in mascot. Otherwise an absolute path to the user's image.
    pub idle_image_path: String,
    pub drag_image_path: String,
    /// The small image that follows the cursor during a drag. Empty means the built-in bun.
    ///
    /// Separate from `drag_image_path`, which replaces the mascot standing on the page:
    /// this one travels with the pointer and has to read at 48px.
    pub drag_badge_image_path: String,
    /// Absolute path to the user's own .html entry file.
    pub custom_html_path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HomeMode {
    Builtin,
    CustomHtml,
}

impl Default for HomeConfig {
    fn default() -> Self {
        Self {
            mode: HomeMode::Builtin,
            title: "洛 映".to_string(),
            subtitle: "请将文件拖到窗口内以打开".to_string(),
            idle_image_path: String::new(),
            drag_image_path: String::new(),
            drag_badge_image_path: String::new(),
            custom_html_path: String::new(),
        }
    }
}

/// 天依蓝. The default accent, and what the reset button restores.
pub const DEFAULT_THEME_COLOR: &str = "#66CCFF";

/// What a file is for the purpose of choosing a view.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DocumentCategory {
    Ppt,
    Pdf,
    Docx,
    Xls,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ViewMode {
    Slide,
    SingleColumn,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolbarStyle {
    Bar,
    Fab,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryBinding {
    pub view_mode: ViewMode,
    pub toolbar_style: ToolbarStyle,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bindings {
    pub ppt: CategoryBinding,
    pub pdf: CategoryBinding,
    pub docx: CategoryBinding,
    pub xls: CategoryBinding,
}

impl Default for Bindings {
    fn default() -> Self {
        // A presentation is shown a slide at a time with the familiar bar. Everything
        // else is a document to read: one continuous column, and a toolbar that stays
        // out of the text.
        Self {
            ppt: CategoryBinding {
                view_mode: ViewMode::Slide,
                toolbar_style: ToolbarStyle::Bar,
            },
            pdf: CategoryBinding {
                view_mode: ViewMode::SingleColumn,
                toolbar_style: ToolbarStyle::Fab,
            },
            docx: CategoryBinding {
                view_mode: ViewMode::SingleColumn,
                toolbar_style: ToolbarStyle::Fab,
            },
            xls: CategoryBinding {
                view_mode: ViewMode::SingleColumn,
                toolbar_style: ToolbarStyle::Fab,
            },
        }
    }
}

impl Bindings {
    /// The binding for a category.
    pub fn for_category(&self, category: DocumentCategory) -> CategoryBinding {
        match category {
            DocumentCategory::Ppt => self.ppt,
            DocumentCategory::Pdf => self.pdf,
            DocumentCategory::Docx => self.docx,
            DocumentCategory::Xls => self.xls,
        }
    }
}

/// How a piece of chrome decides whether to be on screen during a show.
///
/// - Never  it stays put; the presenter decides when it goes away.
/// - Delay  it fades after a few idle seconds and returns on any pointer movement.
/// - Always it is hidden until the pointer enters its hot zone at the screen edge.
///
/// "Always" is not "always visible": the point of it is a projector, where a bar sitting
/// across the bottom of the frame is the one thing an audience keeps looking at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AutoHideMode {
    Never,
    Always,
    Delay,
}

/// When a piece of chrome hides itself, and how long it waits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoHideConfig {
    pub mode: AutoHideMode,
    /// Idle seconds before hiding. Only meaningful when the mode is Delay.
    pub seconds: u32,
}

/// The range a delay is clamped into.
///
/// Clamped rather than rejected, for the same reason the palm threshold is: a slider that
/// can reach 0 would hide the bar before it finished animating in, and the file and the UI
/// must not be able to disagree about what a legal value is.
pub const AUTO_HIDE_MIN_SECONDS: u32 = 1;
pub const AUTO_HIDE_MAX_SECONDS: u32 = 60;
pub const AUTO_HIDE_DEFAULT_SECONDS: u32 = 3;

impl AutoHideConfig {
    /// A delay-mode config, the shape the bottom toolbar defaults to.
    pub const fn delay(seconds: u32) -> Self {
        Self {
            mode: AutoHideMode::Delay,
            seconds,
        }
    }

    /// A config that never hides, the shape the side paging buttons default to.
    pub const fn never() -> Self {
        Self {
            mode: AutoHideMode::Never,
            seconds: AUTO_HIDE_DEFAULT_SECONDS,
        }
    }

    /// The same config with its delay clamped into the offered range.
    ///
    /// Applied on both the patch path and the parse path, so a hand-edited file cannot
    /// carry a value the settings UI could never produce.
    pub fn clamped(self) -> Self {
        Self {
            seconds: self
                .seconds
                .clamp(AUTO_HIDE_MIN_SECONDS, AUTO_HIDE_MAX_SECONDS),
            ..self
        }
    }
}

impl Default for AutoHideConfig {
    fn default() -> Self {
        Self::delay(AUTO_HIDE_DEFAULT_SECONDS)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NavPosition {
    Bottom,
    Side,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InkOnExit {
    Ask,
    Keep,
    Discard,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {

            cache_budget_mb: 2048,
            recent_files: Vec::new(),
            enable_transitions: true,
            // Side, not bottom. The bar already carries the pointer, pen, eraser, undo, clear
            // and the whiteboard; two more buttons in it push the rest off centre for a
            // control the presenter only reaches for at the edge of the screen. A deck
            // projected full screen has two free margins and one busy bottom edge.
            nav_button_position: NavPosition::Side,
            keep_toolbar_in_ink_mode: true,
            ink_on_exit: InkOnExit::Ask,
            bindings: Bindings::default(),
            autostart: false,
            theme_color: DEFAULT_THEME_COLOR.to_string(),
            reader_background: ReaderBackground::default(),
            reader_background_custom: String::new(),
            palm_threshold: 28,
            toolbar_theme_color: String::new(),
            ui_font_size: UiFontSize::default(),
            // A bar across the bottom of the frame is what a projector shows worst, so
            // the toolbar fades on its own after a few idle seconds. The side paging
            // buttons are two small targets at the edge, not something an audience
            // notices, so they stay put unless the presenter says otherwise.
            toolbar_auto_hide: AutoHideConfig::delay(AUTO_HIDE_DEFAULT_SECONDS),
            side_nav_auto_hide: AutoHideConfig::never(),
            home: HomeConfig::default(),
            pptx_engine: PptxEngine::default(),
            window: WindowState::default(),
        }
    }
}

/// Which renderer draws PPTX slides.
///
/// "native" is the engine this app has been building since v1; "react-pptx" is the
/// library-backed one, kept switchable so a real deck can be compared in both before
/// either is dropped.
///
/// kebab-case, like ReaderBackground, and unlike the camelCase structs: these are setting
/// values the frontend writes as literals, not field names. The camelCase rename made the
/// wire form "reactPptx" while the UI sent "react-pptx", so deserialising SettingsPatch
/// rejected every attempt to pick the library engine and the dropdown never moved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PptxEngine {
    Native,
    /// The alias keeps a settings.json written by 2.1.x readable.
    #[serde(alias = "reactPptx")]
    ReactPptx,
}

impl Default for PptxEngine {
    fn default() -> Self {
        // react-pptx from v2.1. The built-in engine remains selectable: it is both the
        // fallback when react-pptx cannot parse an archive and the engine to compare
        // against when a page looks wrong.
        Self::ReactPptx
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapInfo {
    pub settings: AppSettings,
    pub pending_open_path: Option<String>,
    pub fullscreen: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InkStroke {
    pub tool: String,
    pub color: String,
    pub width: f64,
    /// Flat [x0, y0, x1, y1, ...] in slide-normalised coordinates.
    pub points: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InkPage {
    pub page_index: u32,
    pub strokes: Vec<InkStroke>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppErrorPayload {
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeOk {
    pub format: FormatInfo,
    pub bytes: u64,
    pub mtime_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", untagged)]
pub enum ProbeResult {
    Ok {
        ok: bool,
        #[serde(flatten)]
        data: ProbeOk,
    },
    Err {
        ok: bool,
        error: AppErrorPayload,
    },
}

impl ProbeResult {
    pub fn ok(info: ProbeOk) -> Self {
        ProbeResult::Ok { ok: true, data: info }
    }
    pub fn err(code: &str, message: impl Into<String>) -> Self {
        ProbeResult::Err {
            ok: false,
            error: AppErrorPayload {
                code: code.to_string(),
                message: message.into(),
                detail: None,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenOk {
    pub info: DeckInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", untagged)]
pub enum OpenResult {
    Ok {
        ok: bool,
        info: DeckInfo,
    },
    Err {
        ok: bool,
        error: AppErrorPayload,
    },
}

impl OpenResult {
    pub fn ok(info: DeckInfo) -> Self {
        OpenResult::Ok { ok: true, info }
    }
    pub fn err(code: &str, message: impl Into<String>) -> Self {
        OpenResult::Err {
            ok: false,
            error: AppErrorPayload {
                code: code.to_string(),
                message: message.into(),
                detail: None,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOpenResult {
    pub deck_id: String,
    pub slide_paths: Vec<String>,
    pub slide_size: PageSize,
    pub has_macros: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayState {
    pub active: bool,
}

/// The settings patch the renderer sends. Every field is optional, so a partial
/// update cannot reset values the UI did not touch.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SettingsPatch {
    pub cache_budget_mb: Option<u32>,
    pub recent_files: Option<Vec<String>>,
    pub enable_transitions: Option<bool>,
    pub nav_button_position: Option<NavPosition>,
    pub keep_toolbar_in_ink_mode: Option<bool>,
    pub ink_on_exit: Option<InkOnExit>,
    pub bindings: Option<Bindings>,
    pub autostart: Option<bool>,
    pub theme_color: Option<String>,
    pub reader_background: Option<ReaderBackground>,
    pub reader_background_custom: Option<String>,
    pub palm_threshold: Option<u32>,
    pub toolbar_theme_color: Option<String>,
    pub ui_font_size: Option<UiFontSize>,
    pub toolbar_auto_hide: Option<AutoHideConfig>,
    pub side_nav_auto_hide: Option<AutoHideConfig>,
    pub home: Option<HomeConfig>,
    pub window: Option<WindowState>,
    pub pptx_engine: Option<PptxEngine>,
}
#[cfg(test)]
mod tests {
    use super::*;

    /// The engine value the frontend actually sends.
    ///
    /// This is the shape that broke: the enum renamed to camelCase, so the wire form was
    /// "reactPptx" while Sheets.tsx sent "react-pptx". SettingsPatch has no
    /// deny_unknown_fields, so the mismatch did not raise an error — the field was simply
    /// dropped, the patch looked empty, and the dropdown snapped back.
    #[test]
    fn a_patch_carrying_react_pptx_deserialises() {
        let patch: SettingsPatch =
            serde_json::from_str(r#"{"pptxEngine":"react-pptx"}"#).expect("patch parses");
        assert_eq!(patch.pptx_engine, Some(PptxEngine::ReactPptx));
    }

    #[test]
    fn a_patch_carrying_native_deserialises() {
        let patch: SettingsPatch =
            serde_json::from_str(r#"{"pptxEngine":"native"}"#).expect("patch parses");
        assert_eq!(patch.pptx_engine, Some(PptxEngine::Native));
    }

    /// Both settings files already written by 2.1.x used the camelCase spelling.
    #[test]
    fn the_old_camel_case_spelling_still_loads() {
        let patch: SettingsPatch =
            serde_json::from_str(r#"{"pptxEngine":"reactPptx"}"#).expect("patch parses");
        assert_eq!(patch.pptx_engine, Some(PptxEngine::ReactPptx));
    }

    /// What gets written back must be the spelling the frontend reads.
    #[test]
    fn serialising_writes_the_kebab_form() {
        let json = serde_json::to_string(&PptxEngine::ReactPptx).expect("serialises");
        assert_eq!(json, r#""react-pptx""#);
        let json = serde_json::to_string(&PptxEngine::Native).expect("serialises");
        assert_eq!(json, r#""native""#);
    }

    /// Every setting enum must round-trip through the literal the frontend uses.
    #[test]
    fn the_other_setting_enums_match_the_frontend() {
        assert_eq!(
            serde_json::to_string(&ReaderBackground::FollowTheme).unwrap(),
            r#""follow-theme""#
        );
        assert_eq!(serde_json::to_string(&UiFontSize::Small).unwrap(), r#""small""#);
        assert_eq!(serde_json::to_string(&NavPosition::Side).unwrap(), r#""side""#);
    }
}
