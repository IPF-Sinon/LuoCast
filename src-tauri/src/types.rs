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
    /// Whether a show's element moves survive the show.
    ///
    /// Distinct from allow_element_move, which only grants permission to drag: keeping the
    /// result is a different decision, and the default is not to.
    pub keep_element_move: bool,
    /// Whether a show's element scale and rotation survive the show.
    pub keep_element_scale: bool,
    /// Per-category view and toolbar, so a document reads and a deck presents.
    pub bindings: Bindings,
    /// Start with Windows to preload the webview.
    pub autostart: bool,
    /// Whether closing the window hides it in the tray instead of exiting.
    ///
    /// Separate from autostart: wanting the app warm at login and wanting the close
    /// button to hide it are two different preferences, and tying them together meant
    /// turning on autostart silently changed what the close button did.
    pub close_to_tray: bool,
    /// The accent colour the whole UI derives from.
    pub theme_color: String,
    /// What the reading column's paper sits on.
    pub reader_background: ReaderBackground,
    /// Used when `reader_background` is Custom.
    pub reader_background_custom: String,
    /// A colour for the floating ball alone. Empty means it follows the theme.
    pub toolbar_theme_color: String,
    /// Whether the window reopens at the size it was last closed at.
    ///
    /// Off means every launch opens at the default size, which is what someone wants when
    /// they move the window around for reasons unrelated to how they like the app.
    pub remember_window_size: bool,
    /// How opaque the side paging rail is, 30..100 as a percentage.
    pub side_nav_opacity: u32,
    /// Which "start the show" offer the preview footer makes.
    pub show_start_mode: ShowStartMode,
    /// Whether the preview shows a button that opens the file in its associated program.
    ///
    /// Off by default: most readers never want it, and it is a second way to leave the app
    /// sitting next to the one that matters.
    pub show_open_external: bool,
    /// The WPS Office executable to use, or empty to detect it.
    pub wps_path: String,
    /// Whether elements can be dragged during a show by default.
    ///
    /// A show can turn it off from its own right-click menu for that show only; this is the
    /// value a show starts from.
    pub allow_element_move: bool,
    /// Whether elements can be resized and rotated during a show by default.
    ///
    /// A show can turn it on from its own right-click menu for that show only; this is
    /// the value a show starts from.
    pub allow_element_transform: bool,
    /// Whether a launch quietly asks whether a newer release exists.
    pub update_auto_check: bool,
    /// An HTTPS base URL that proxies the GitHub release API, or empty for GitHub itself.
    ///
    /// Transport only: the release it resolves to is the same repository, and nothing here
    /// is authenticated, so a mirror can serve the answer but cannot vouch for it.
    pub update_mirror: String,
    /// How opaque the floating toolbar and side bar are, 30..100 as a percentage.
    ///
    /// Configurable because a projector washes out a translucent bar and a whiteboard
    /// behind one makes it hard to read: the same 82% that reads well on a laptop is
    /// nearly invisible on a classroom projector.
    pub toolbar_opacity: u32,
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
    /// Where the window was and how big it was when it last closed.
    pub window: WindowState,
    /// A size the app should always open at, ignoring the remembered one while it is on.
    pub fixed_window_size: FixedWindowSize,
    /// Close document tabs when the app is minimized. Default true.
    pub close_tabs_on_minimize: bool,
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
/// 660x432 is 60% of the 1100x720 the app used to open at: small enough to sit beside the
/// document being presented without taking the whole display, and still wide enough for the
/// reading column to lay a page out. It must match the window declared in tauri.conf.json:
/// this is what a settings file written before the field existed falls back to.
///
/// A remembered size is never rescaled to this value on launch. Someone who sized the window
/// to what they wanted keeps it; only a fresh install (or "remember window size" turned off)
/// opens here.
pub const DEFAULT_WINDOW_WIDTH: u32 = 660;
pub const DEFAULT_WINDOW_HEIGHT: u32 = 432;

/// The largest size a fixed window may be set to.
///
/// A sanity bound rather than a real display size: 8192 covers an 8K panel, and anything past
/// it is a bad number typed into the field rather than a window anybody wants.
pub const MAX_FIXED_WINDOW_SIZE: u32 = 8192;

/// A window size the app is pinned to, instead of one it remembers.
///
/// Kept apart from `WindowState` because the two answer different questions. `window` is
/// where the user last left the window, and is only a default; this is a size they have
/// decided the app should always open at. A fixed size wins over a remembered one, and the
/// remembered one is left untouched rather than overwritten, so turning the switch off brings
/// the old behaviour straight back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedWindowSize {
    pub enabled: bool,
    pub width: u32,
    pub height: u32,
    /// Put the size back after the window is restored from minimized.
    ///
    /// Off by default: some users minimize precisely to get the window out of the way and
    /// expect it to come back however they left it. When on, the window manager's restored
    /// size is overridden, because that size is not necessarily the fixed one.
    pub apply_on_unminimize: bool,
    /// Fixed logical position; None keeps the remembered position.
    #[serde(default)]
    pub x: Option<i32>,
    #[serde(default)]
    pub y: Option<i32>,
}

impl Default for FixedWindowSize {
    fn default() -> Self {
        Self {
            enabled: false,
            width: DEFAULT_WINDOW_WIDTH,
            height: DEFAULT_WINDOW_HEIGHT,
            apply_on_unminimize: false,
            x: None,
            y: None,
        }
    }
}

impl FixedWindowSize {
    /// The same value with the size clamped into the range the window manager can honour.
    ///
    /// Applied on both the patch path and the parse path, so a hand-edited file cannot hold a
    /// size the settings UI could never produce, and a slider that produced 0 lands on the
    /// smallest usable window rather than an invisible one.
    pub fn clamped(self) -> Self {
        Self {
            width: self.width.clamp(MIN_WINDOW_WIDTH, MAX_FIXED_WINDOW_SIZE),
            height: self.height.clamp(MIN_WINDOW_HEIGHT, MAX_FIXED_WINDOW_SIZE),
            ..self
        }
    }

    /// The size to apply, when the feature is on.
    pub fn size(self) -> Option<(u32, u32)> {
        let clamped = self.clamped();
        if clamped.enabled {
            Some((clamped.width, clamped.height))
        } else {
            None
        }
    }
}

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

/// What kind of document a file is, for choosing how to open it elsewhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DocumentKind {
    Presentation,
    Document,
    Sheet,
    Pdf,
}

impl DocumentKind {
    /// Classify by extension. An unknown extension is treated as a presentation, which is
    /// what this application exists for and what its own file associations cover.
    pub fn from_path(path: &str) -> Self {
        let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        match ext.as_str() {
            "docx" | "docm" | "dotx" | "doc" | "dot" => Self::Document,
            "xlsx" | "xlsm" | "xltx" | "xls" | "xlt" | "xla" | "csv" | "tsv" => Self::Sheet,
            "pdf" => Self::Pdf,
            _ => Self::Presentation,
        }
    }
}

/// What the preview offers when a show is about to start.
///
/// A presenter either always starts where they are — checking one page before class — or
/// always from the beginning. "Prefer" offers both with one of them primary; "only" hides
/// the other, because a button that is never pressed is a button in the way.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ShowStartMode {
    PreferHere,
    PreferStart,
    HereOnly,
    StartOnly,
}

impl Default for ShowStartMode {
    fn default() -> Self {
        Self::PreferHere
    }
}

pub const DEFAULT_TOOLBAR_OPACITY: u32 = 60;

/// Default opacity of the side paging rail, as a percentage.
///
/// Lighter than the toolbar used to be on purpose: the rail is two small tiles at the
/// edge of the screen, and a translucent rail over a slide reads as part of the room
/// rather than as a control panel dropped on it.
pub const DEFAULT_SIDE_NAV_OPACITY: u32 = 60;

/// Lowest opacity the settings accept.
///
/// Below this the bar stops being readable against a bright slide, which is worse than
/// not offering the setting at all.
pub const MIN_TOOLBAR_OPACITY: u32 = 30;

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
    /// Presentation chrome overrides, per file type. None follows the app-wide default.
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nav_position: Option<NavPosition>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub toolbar_auto_hide: Option<AutoHideConfig>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub side_nav_auto_hide: Option<AutoHideConfig>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_toolbar_in_ink_mode: Option<bool>,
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
                nav_position: None,
                toolbar_auto_hide: None,
                side_nav_auto_hide: None,
                keep_toolbar_in_ink_mode: None,
            },
            pdf: CategoryBinding {
                view_mode: ViewMode::SingleColumn,
                toolbar_style: ToolbarStyle::Fab,
                nav_position: None,
                toolbar_auto_hide: None,
                side_nav_auto_hide: None,
                keep_toolbar_in_ink_mode: None,
            },
            docx: CategoryBinding {
                view_mode: ViewMode::SingleColumn,
                toolbar_style: ToolbarStyle::Fab,
                nav_position: None,
                toolbar_auto_hide: None,
                side_nav_auto_hide: None,
                keep_toolbar_in_ink_mode: None,
            },
            xls: CategoryBinding {
                view_mode: ViewMode::SingleColumn,
                toolbar_style: ToolbarStyle::Fab,
                nav_position: None,
                toolbar_auto_hide: None,
                side_nav_auto_hide: None,
                keep_toolbar_in_ink_mode: None,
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
            // Off by default: keeping a moved answer key is a deliberate choice, and a deck
            // that rearranged itself after one lesson would be a surprise.
            keep_element_move: false,
            keep_element_scale: false,
            bindings: Bindings::default(),
            autostart: false,
            close_to_tray: true,
            theme_color: DEFAULT_THEME_COLOR.to_string(),
            reader_background: ReaderBackground::default(),
            reader_background_custom: String::new(),
            palm_threshold: 28,
            toolbar_theme_color: String::new(),
            remember_window_size: true,
            toolbar_opacity: DEFAULT_TOOLBAR_OPACITY,
            side_nav_opacity: DEFAULT_SIDE_NAV_OPACITY,
            show_start_mode: ShowStartMode::default(),
            show_open_external: false,
            wps_path: String::new(),
            allow_element_move: true,
            allow_element_transform: false,
            update_auto_check: true,
            update_mirror: String::new(),
            ui_font_size: UiFontSize::default(),
            // A bar across the bottom of the frame is what a projector shows worst, so
            // the toolbar fades on its own after a few idle seconds. The side paging
            // buttons are two small targets at the edge, not something an audience
            // notices, so they stay put unless the presenter says otherwise.
            toolbar_auto_hide: AutoHideConfig::delay(AUTO_HIDE_DEFAULT_SECONDS),
            side_nav_auto_hide: AutoHideConfig::never(),
            home: HomeConfig::default(),
            window: WindowState::default(),
            fixed_window_size: FixedWindowSize::default(),
            close_tabs_on_minimize: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapInfo {
    pub settings: AppSettings,
    pub pending_open_path: Option<String>,
    pub fullscreen: bool,
    /// Where this launch is keeping its data, decided before anything was read or written.
    pub data_root: DataRootInfo,
}

/// Which layout this launch is using on disk.
///
/// An install build keeps its data in the platform app-data directory; a portable build keeps
/// it in a folder beside the executable, so the whole thing can travel on a USB stick.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DataMode {
    Install,
    Portable,
}

/// What the renderer is told about the data root at startup.
///
/// Not a preference and never written back to settings.json: it describes where this process
/// actually resolved its folders, so the settings sheet can show the path and say when a
/// portable folder was created or was migrated from an older install.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataRootInfo {
    pub mode: DataMode,
    /// Absolute path the app reads and writes settings, ink and cache under.
    pub path: String,
    /// True when this launch created the folder for the first time.
    pub created: bool,
    /// True when settings and annotations were copied in from a previous install.
    pub migrated: bool,
    /// Set when the folder cannot be used. The UI must show this rather than pretend the
    /// launch is normal: a portable build on a read-only drive has nowhere to save, and
    /// silently writing somewhere else would hide that from the user.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl Default for DataRootInfo {
    fn default() -> Self {
        Self {
            mode: DataMode::Install,
            path: String::new(),
            created: false,
            migrated: false,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InkStroke {
    pub tool: String,
    pub color: String,
    pub width: f64,
    /// The width at each point when it is not constant, e.g. a palm eraser.
    ///
    /// Optional and skipped when empty, so a file written before this field existed loads
    /// unchanged and a pen stroke stays one number per stroke instead of one per point.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub point_widths: Option<Vec<f64>>,
    /// Flat [x0, y0, x1, y1, ...] in slide-normalised coordinates.
    pub points: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InkPage {
    pub page_index: u32,
    pub strokes: Vec<InkStroke>,
    /// Element moves and scale the presenter asked to keep, keyed by shape.
    ///
    /// Absent in every file written before this field existed, so it is optional and
    /// defaults to empty: an older annotation file still loads exactly as it did.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub transforms: Vec<InkTransform>,
}

/// One element's kept placement, in slide pixels and scale from the shape as authored.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InkTransform {
    pub node_id: String,
    pub x: f64,
    pub y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub rotation_deg: f64,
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

/// How the window is behaving, reported apart from whether a show is running.
///
/// A fullscreen window is not a show: the reader can go fullscreen to read a document,
/// and a show can be left while the window stays fullscreen. The renderer needs both
/// facts and they are not the same fact.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowStateEvent {
    pub fullscreen: bool,
    pub maximized: bool,
    pub minimized: bool,
    /// The X-button minimize-to-tray state. This is the minimize behavior the
    /// close-tabs-on-minimize and fixed-size-on-restore settings refer to; the normal
    /// taskbar minimize button (the minus sign) is reported separately via minimized.
    pub hidden: bool,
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
    pub keep_element_move: Option<bool>,
    pub keep_element_scale: Option<bool>,
    pub bindings: Option<Bindings>,
    pub autostart: Option<bool>,
    pub close_to_tray: Option<bool>,
    pub theme_color: Option<String>,
    pub reader_background: Option<ReaderBackground>,
    pub reader_background_custom: Option<String>,
    pub palm_threshold: Option<u32>,
    pub toolbar_theme_color: Option<String>,
    pub toolbar_opacity: Option<u32>,
    pub remember_window_size: Option<bool>,
    pub side_nav_opacity: Option<u32>,
    pub update_auto_check: Option<bool>,
    pub show_open_external: Option<bool>,
    pub wps_path: Option<String>,
    pub allow_element_move: Option<bool>,
    pub allow_element_transform: Option<bool>,
    pub show_start_mode: Option<ShowStartMode>,
    pub update_mirror: Option<String>,
    pub ui_font_size: Option<UiFontSize>,
    pub toolbar_auto_hide: Option<AutoHideConfig>,
    pub side_nav_auto_hide: Option<AutoHideConfig>,
    pub home: Option<HomeConfig>,
    pub window: Option<WindowState>,
    pub fixed_window_size: Option<FixedWindowSize>,
    pub close_tabs_on_minimize: Option<bool>,
}
#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn the_default_window_is_sixty_percent_of_the_old_one() {
        // The packaging default in tauri.conf.json has to agree with these; the point of the
        // constant is that a settings file written before the size was chosen lands here.
        assert_eq!(DEFAULT_WINDOW_WIDTH, 660);
        assert_eq!(DEFAULT_WINDOW_HEIGHT, 432);
        let state = WindowState::default();
        assert_eq!((state.width, state.height), (660, 432));
        // The floor is unchanged: a window can still be shrunk to sit beside a document.
        assert_eq!((MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT), (480, 360));
    }

    #[test]
    fn a_fixed_size_is_clamped_into_the_usable_range() {
        // A value the UI could never produce, or a hand-edited file, must not be obeyed
        // literally: 0 is an invisible window and 99999 is a window nobody can reach.
        let tiny = FixedWindowSize {
            enabled: true,
            width: 0,
            height: 0,
            apply_on_unminimize: false,
            x: None,
            y: None,
        }
        .clamped();
        assert_eq!((tiny.width, tiny.height), (MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT));

        let huge = FixedWindowSize {
            enabled: true,
            width: 99999,
            height: 99999,
            apply_on_unminimize: false,
            x: None,
            y: None,
        }
        .clamped();
        assert_eq!(
            (huge.width, huge.height),
            (MAX_FIXED_WINDOW_SIZE, MAX_FIXED_WINDOW_SIZE)
        );

        // A value inside the range is left exactly as it is.
        let kept = FixedWindowSize {
            enabled: true,
            width: 800,
            height: 600,
            apply_on_unminimize: true,
            x: None,
            y: None,
        }
        .clamped();
        assert_eq!((kept.width, kept.height), (800, 600));
        assert!(kept.apply_on_unminimize);
    }

    #[test]
    fn a_fixed_size_has_no_effect_until_it_is_enabled() {
        // The default is off, so an existing settings file keeps opening at the remembered or
        // default size until the user turns the switch on.
        assert!(!FixedWindowSize::default().enabled);
        assert_eq!(FixedWindowSize::default().size(), None);
        assert_eq!(
            FixedWindowSize {
                enabled: true,
                width: 700,
                height: 500,
            apply_on_unminimize: false,
            x: None,
            y: None,
            }
            .size(),
            Some((700, 500))
        );
    }
}
