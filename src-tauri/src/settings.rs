//! Persisted preferences.
//!
//! OWNER: lead
//!
//! Settings are a plain JSON file. A hand-edited file must never break the app, so
//! parsing falls back per field rather than failing the whole load.

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::AppHandle;

/// Serialises the read-modify-write of the settings file.
///
/// Every save is "load the whole file, change one field, write it back". Two of those
/// running at once — a window drag saving geometry while a slider saves a preference —
/// each wrote a file based on what it read before the other finished, so one of the two
/// changes vanished. The lock makes the pair atomic.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

use crate::types::{AppSettings, SettingsPatch};

fn settings_path(app: &AppHandle) -> PathBuf {
    crate::paths::config_dir(app).join("settings.json")
}

/// Read settings, falling back to defaults field by field.
pub fn load(app: &AppHandle) -> AppSettings {
    let path = settings_path(app);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return AppSettings::default();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return AppSettings::default();
    };
    parse_settings(&value)
}

/// Apply a partial update and persist it, reporting any failure to the caller.
pub fn save(app: &AppHandle, patch: SettingsPatch) -> Result<AppSettings, String> {
    let _guard = WRITE_LOCK.lock().map_err(|_| "设置写入锁已损坏".to_string())?;
    let mut current = load(app);
    apply_patch(&mut current, patch);
    let path = settings_path(app);
    if let Some(dir) = path.parent() {
        crate::paths::ensure_dir(dir).map_err(|e| format!("无法创建设置目录：{e}"))?;
    }
    let text = serde_json::to_string_pretty(&current).map_err(|e| format!("无法序列化设置：{e}"))?;
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, text).map_err(|e| format!("无法写入设置临时文件：{e}"))?;
    std::fs::rename(&temp, &path).map_err(|e| format!("无法替换设置文件：{e}"))?;
    Ok(current)
}

/// Merge a patch into settings.
pub fn apply_patch(current: &mut AppSettings, patch: SettingsPatch) {
    if let Some(v) = patch.cache_budget_mb {
        current.cache_budget_mb = v;
    }
    if let Some(v) = patch.recent_files {
        current.recent_files = v;
    }
    if let Some(v) = patch.enable_transitions {
        current.enable_transitions = v;
    }
    if let Some(v) = patch.nav_button_position {
        current.nav_button_position = v;
    }
    if let Some(v) = patch.keep_toolbar_in_ink_mode {
        current.keep_toolbar_in_ink_mode = v;
    }
    if let Some(v) = patch.ink_on_exit {
        current.ink_on_exit = v;
    }
    if let Some(v) = patch.keep_element_move {
        current.keep_element_move = v;
    }
    if let Some(v) = patch.keep_element_scale {
        current.keep_element_scale = v;
    }
    if let Some(v) = patch.bindings {
        current.bindings = v;
    }
    if let Some(v) = patch.close_to_tray {
        current.close_to_tray = v;
    }
    if let Some(v) = patch.close_tabs_on_minimize {
        current.close_tabs_on_minimize = v;
    }
    if let Some(v) = patch.autostart {
        current.autostart = v;
    }
    if let Some(v) = patch.theme_color {
        current.theme_color = v;
    }
    if let Some(v) = patch.home {
        current.home = v;
    }
    if let Some(v) = patch.toolbar_theme_color {
        if v.is_empty() || is_css_colour(&v) {
            current.toolbar_theme_color = v;
        }
    }
    if let Some(v) = patch.show_start_mode {
        current.show_start_mode = v;
    }
    if let Some(v) = patch.show_open_external {
        current.show_open_external = v;
    }
    if let Some(v) = patch.allow_element_move {
        current.allow_element_move = v;
    }
    if let Some(v) = patch.allow_element_transform {
        current.allow_element_transform = v;
    }
    if let Some(v) = patch.wps_path {
        current.wps_path = v.trim().to_string();
    }
    if let Some(v) = patch.update_auto_check {
        current.update_auto_check = v;
    }
    if let Some(v) = patch.update_mirror {
        // Only an http(s) base is accepted: this string is pasted in front of a request,
        // and any other scheme would be a request the app cannot make meaningful sense of.
        let trimmed = v.trim().to_string();
        if trimmed.is_empty()
            || trimmed.starts_with("https://")
            || trimmed.starts_with("http://")
        {
            current.update_mirror = trimmed;
        }
    }
    if let Some(v) = patch.side_nav_opacity {
        current.side_nav_opacity = v.clamp(crate::types::MIN_TOOLBAR_OPACITY, 100);
    }
    if let Some(v) = patch.remember_window_size {
        current.remember_window_size = v;
    }
    if let Some(v) = patch.toolbar_opacity {
        // Clamped, not rejected: a value outside the range is a slider that went wrong,
        // and the honest repair is the nearest usable opacity rather than no change.
        current.toolbar_opacity =
            v.clamp(crate::types::MIN_TOOLBAR_OPACITY, 100);
    }
    if let Some(v) = patch.palm_threshold {
        // Clamped rather than rejected: a slider that can produce 0 would turn every touch
        // into a palm, and one that can produce 400 would never fire. The range is the one the
        // settings slider offers, so the file and the UI cannot disagree.
        current.palm_threshold = v.clamp(16, 80);
    }
    if let Some(v) = patch.ui_font_size {
        current.ui_font_size = v;
    }
    if let Some(v) = patch.toolbar_auto_hide {
        // Clamped for the same reason: a delay of 0 would hide the bar mid-animation.
        current.toolbar_auto_hide = v.clamped();
    }
    if let Some(v) = patch.side_nav_auto_hide {
        current.side_nav_auto_hide = v.clamped();
    }
    if let Some(v) = patch.reader_background {
        current.reader_background = v;
    }
    if let Some(v) = patch.reader_background_custom {
        if v.is_empty() || is_css_colour(&v) {
            current.reader_background_custom = v;
        }
    }
    if let Some(v) = patch.window {
        current.window = v;
    }
    if let Some(v) = patch.fixed_window_size {
        // Clamped, not rejected, for the same reason the opacities are: a value outside the
        // range is a field that went wrong, and the honest repair is the nearest usable size.
        current.fixed_window_size = v.clamped();
    }
}

/// Read settings from arbitrary JSON, keeping a default for anything unusable.
pub fn parse_settings(value: &serde_json::Value) -> AppSettings {
    let mut out = AppSettings::default();
    if let Some(v) = value.get("cacheBudgetMb").and_then(|v| v.as_u64()) {
        out.cache_budget_mb = v as u32;
    }
    if let Some(v) = value.get("recentFiles").and_then(|v| v.as_array()) {
        out.recent_files = v
            .iter()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect();
    }
    if let Some(v) = value.get("enableTransitions").and_then(|v| v.as_bool()) {
        out.enable_transitions = v;
    }
    if let Some(v) = value.get("keepToolbarInInkMode").and_then(|v| v.as_bool()) {
        out.keep_toolbar_in_ink_mode = v;
    }
    // A file written before this field existed keeps the default, which is the side. Only
    // an explicit "bottom" moves the buttons into the bar: that way a user who chose it is
    // never overridden, and an older file is not read as having chosen the old default.
    if let Some(v) = value.get("navButtonPosition").and_then(|v| v.as_str()) {
        out.nav_button_position = match v {
            "bottom" => crate::types::NavPosition::Bottom,
            _ => crate::types::NavPosition::Side,
        };
    }
    if let Some(v) = value.get("inkOnExit").and_then(|v| v.as_str()) {
        out.ink_on_exit = match v {
            "keep" => crate::types::InkOnExit::Keep,
            "discard" => crate::types::InkOnExit::Discard,
            _ => crate::types::InkOnExit::Ask,
        };
    }
    if let Some(v) = value.get("closeToTray").and_then(|v| v.as_bool()) {
        out.close_to_tray = v;
    }
    if let Some(v) = value.get("closeTabsOnMinimize").and_then(|v| v.as_bool()) {
        out.close_tabs_on_minimize = v;
    }
    if let Some(v) = value.get("autostart").and_then(|v| v.as_bool()) {
        out.autostart = v;
    }
    if let Some(bindings) = value.get("bindings") {
        out.bindings = parse_bindings(bindings);
    }
    if let Some(home) = value.get("home") {
        out.home = parse_home(home);
    }
    if let Some(v) = value.get("readerBackground").and_then(|v| v.as_str()) {
        out.reader_background = match v {
            "grey" => crate::types::ReaderBackground::Grey,
            "white" => crate::types::ReaderBackground::White,
            "night" => crate::types::ReaderBackground::Night,
            "custom" => crate::types::ReaderBackground::Custom,
            // Anything unrecognised falls back to the default rather than being an error:
            // a settings file from a newer build must not stop this one from starting.
            _ => crate::types::ReaderBackground::FollowTheme,
        };
    }
    if let Some(v) = value.get("readerBackgroundCustom").and_then(|v| v.as_str()) {
        // The value is written into a CSS variable, so it has to be a colour and nothing
        // else; a stray ; or } would escape the declaration.
        if is_css_colour(v) {
            out.reader_background_custom = v.to_string();
        }
    }
    if let Some(v) = value.get("toolbarThemeColor").and_then(|v| v.as_str()) {
        // Empty means "follow the theme"; anything else has to be a colour, because it is
        // written into a CSS variable.
        if v.is_empty() || is_css_colour(v) {
            out.toolbar_theme_color = v.to_string();
        }
    }
    if let Some(v) = value.get("palmThreshold").and_then(|v| v.as_u64()) {
        out.palm_threshold = (v as u32).clamp(16, 80);
    }
    if let Some(v) = value.get("showStartMode").and_then(|v| v.as_str()) {
        out.show_start_mode = match v {
            "prefer-start" => crate::types::ShowStartMode::PreferStart,
            "here-only" => crate::types::ShowStartMode::HereOnly,
            "start-only" => crate::types::ShowStartMode::StartOnly,
            "prefer-here" => crate::types::ShowStartMode::PreferHere,
            // An unknown value keeps the default rather than failing the whole file.
            _ => out.show_start_mode,
        };
    }
    if let Some(v) = value.get("showOpenExternal").and_then(|v| v.as_bool()) {
        out.show_open_external = v;
    }
    if let Some(v) = value.get("allowElementMove").and_then(|v| v.as_bool()) {
        out.allow_element_move = v;
    }
    if let Some(v) = value.get("allowElementTransform").and_then(|v| v.as_bool()) {
        out.allow_element_transform = v;
    }
    // Without these two the exit dialog's answer survived only until the next launch:
    // apply_patch wrote them into the running settings, but the file was re-read on every
    // start and the values went back to their defaults.
    if let Some(v) = value.get("keepElementMove").and_then(|v| v.as_bool()) {
        out.keep_element_move = v;
    }
    if let Some(v) = value.get("keepElementScale").and_then(|v| v.as_bool()) {
        out.keep_element_scale = v;
    }
    if let Some(v) = value.get("wpsPath").and_then(|v| v.as_str()) {
        out.wps_path = v.trim().to_string();
    }
    if let Some(v) = value.get("updateAutoCheck").and_then(|v| v.as_bool()) {
        out.update_auto_check = v;
    }
    if let Some(v) = value.get("updateMirror").and_then(|v| v.as_str()) {
        let trimmed = v.trim();
        if trimmed.is_empty() || trimmed.starts_with("https://") || trimmed.starts_with("http://") {
            out.update_mirror = trimmed.to_string();
        }
    }
    if let Some(v) = value.get("sideNavOpacity").and_then(|v| v.as_u64()) {
        out.side_nav_opacity = (v as u32).clamp(crate::types::MIN_TOOLBAR_OPACITY, 100);
    }
    if let Some(v) = value.get("rememberWindowSize").and_then(|v| v.as_bool()) {
        out.remember_window_size = v;
    }
    if let Some(v) = value.get("toolbarOpacity").and_then(|v| v.as_u64()) {
        out.toolbar_opacity = (v as u32).clamp(crate::types::MIN_TOOLBAR_OPACITY, 100);
    }
    if let Some(v) = value.get("uiFontSize").and_then(|v| v.as_str()) {
        // An unrecognised value keeps the default rather than failing the whole file, the
        // same rule every other field here follows.
        out.ui_font_size = match v {
            "small" => crate::types::UiFontSize::Small,
            "large" => crate::types::UiFontSize::Large,
            _ => crate::types::UiFontSize::Normal,
        };
    }
    if let Some(v) = value.get("toolbarAutoHide") {
        out.toolbar_auto_hide = parse_auto_hide(v, out.toolbar_auto_hide);
    }
    if let Some(v) = value.get("sideNavAutoHide") {
        out.side_nav_auto_hide = parse_auto_hide(v, out.side_nav_auto_hide);
    }
    if let Some(window) = value.get("window") {
        out.window = parse_window(window);
    }
    if let Some(fixed) = value.get("fixedWindowSize") {
        out.fixed_window_size = parse_fixed_window_size(fixed);
    }
    if let Some(v) = value.get("themeColor").and_then(|v| v.as_str()) {
        // Anything that is not a colour would be written into a CSS variable and break the
        // whole palette, so an unusable value keeps the default instead.
        if is_css_colour(v) {
            out.theme_color = v.to_string();
        }
    }
    out
}

/// Read one auto-hide config, keeping the default for anything unusable.
///
/// A field at a time, like everything else here: an unrecognised mode must not discard a
/// good delay beside it, and a settings file written by a newer build must not stop this
/// one from starting.
fn parse_auto_hide(value: &serde_json::Value, fallback: crate::types::AutoHideConfig) -> crate::types::AutoHideConfig {
    let mut out = fallback;
    if let Some(v) = value.get("mode").and_then(|v| v.as_str()) {
        out.mode = match v {
            "never" => crate::types::AutoHideMode::Never,
            "always" => crate::types::AutoHideMode::Always,
            "delay" => crate::types::AutoHideMode::Delay,
            // Unrecognised keeps the fallback, which for the toolbar is the delay it has
            // always had, so an older file does not suddenly pin a bar to the screen.
            _ => fallback.mode,
        };
    }
    if let Some(v) = value.get("seconds").and_then(|v| v.as_u64()) {
        out.seconds = (v.min(u32::MAX as u64) as u32)
            .clamp(crate::types::AUTO_HIDE_MIN_SECONDS, crate::types::AUTO_HIDE_MAX_SECONDS);
    }
    out
}

/// Whether a string is safe to put in a CSS variable as a colour.
///
/// Deliberately narrow: hex, or a bare colour function. A value carrying ; or } could
/// escape the declaration and inject arbitrary rules.
fn is_css_colour(value: &str) -> bool {
    let v = value.trim();
    if v.is_empty() || v.len() > 64 {
        return false;
    }
    if let Some(hex) = v.strip_prefix('#') {
        return (hex.len() == 3 || hex.len() == 6 || hex.len() == 8)
            && hex.chars().all(|c| c.is_ascii_hexdigit());
    }
    let lower = v.to_ascii_lowercase();
    let known = ["rgb(", "rgba(", "hsl(", "hsla(", "oklch(", "oklab(", "lab(", "lch("];
    known.iter().any(|p| lower.starts_with(p))
        && v.ends_with(')')
        && !v.contains(';')
        && !v.contains('}')
        && !v.contains('{')
}

/// Read the fixed-window preference, keeping a default for anything unusable.
///
/// Per field, like everything else here: a bad width must not discard a good height, and a
/// file written by a newer build must not stop this one from starting.
fn parse_fixed_window_size(value: &serde_json::Value) -> crate::types::FixedWindowSize {
    let mut out = crate::types::FixedWindowSize::default();
    if let Some(v) = value.get("enabled").and_then(|v| v.as_bool()) {
        out.enabled = v;
    }
    if let Some(v) = value.get("applyOnUnminimize").and_then(|v| v.as_bool()) {
        out.apply_on_unminimize = v;
    }
    if let Some(v) = value.get("x").and_then(|v| v.as_i64()) {
        out.x = Some(v.clamp(i32::MIN as i64, i32::MAX as i64) as i32);
    }
    if let Some(v) = value.get("y").and_then(|v| v.as_i64()) {
        out.y = Some(v.clamp(i32::MIN as i64, i32::MAX as i64) as i32);
    }
    if let Some(v) = value.get("width").and_then(|v| v.as_u64()) {
        out.width = (v.min(u32::MAX as u64) as u32)
            .clamp(crate::types::MIN_WINDOW_WIDTH, crate::types::MAX_FIXED_WINDOW_SIZE);
    }
    if let Some(v) = value.get("height").and_then(|v| v.as_u64()) {
        out.height = (v.min(u32::MAX as u64) as u32)
            .clamp(crate::types::MIN_WINDOW_HEIGHT, crate::types::MAX_FIXED_WINDOW_SIZE);
    }
    out
}

/// Read the saved window geometry, rejecting anything that would open an unusable window.
///
/// A stored size below the minimum is treated as corrupt rather than obeyed: a window too
/// small to hold the UI is worse than a fresh default, and there is no way for the user to
/// recover from it because they cannot see the controls.
pub fn parse_window_for_test(value: &serde_json::Value) -> crate::types::WindowState {
    parse_window(value)
}

fn parse_window(value: &serde_json::Value) -> crate::types::WindowState {
    let mut out = crate::types::WindowState::default();
    if let Some(w) = value.get("width").and_then(|v| v.as_u64()) {
        let w = w.min(u32::MAX as u64) as u32;
        if w >= crate::types::MIN_WINDOW_WIDTH {
            out.width = w;
        }
    }
    if let Some(h) = value.get("height").and_then(|v| v.as_u64()) {
        let h = h.min(u32::MAX as u64) as u32;
        if h >= crate::types::MIN_WINDOW_HEIGHT {
            out.height = h;
        }
    }
    // A position is kept as-is: whether it is on a screen is a question for the monitor
    // layout at startup, not for the file. Settings cannot know what will be plugged in.
    out.x = value
        .get("x")
        .and_then(|v| v.as_i64())
        .map(|v| v.clamp(i32::MIN as i64, i32::MAX as i64) as i32);
    out.y = value
        .get("y")
        .and_then(|v| v.as_i64())
        .map(|v| v.clamp(i32::MIN as i64, i32::MAX as i64) as i32);
    if let Some(m) = value.get("maximized").and_then(|v| v.as_bool()) {
        out.maximized = m;
    }
    out
}

/// Read the home page configuration, keeping a default for any unusable field.
fn parse_home(value: &serde_json::Value) -> crate::types::HomeConfig {
    let mut out = crate::types::HomeConfig::default();
    let text = |name: &str| {
        value
            .get(name)
            .and_then(|v| v.as_str())
            .map(str::to_string)
    };
    if let Some(v) = text("mode") {
        out.mode = if v == "custom-html" {
            crate::types::HomeMode::CustomHtml
        } else {
            crate::types::HomeMode::Builtin
        };
    }
    if let Some(v) = text("title") {
        out.title = v;
    }
    if let Some(v) = text("subtitle") {
        out.subtitle = v;
    }
    if let Some(v) = text("idleImagePath") {
        out.idle_image_path = v;
    }
    if let Some(v) = text("dragImagePath") {
        out.drag_image_path = v;
    }
    if let Some(v) = text("customHtmlPath") {
        out.custom_html_path = v;
    }
    out
}

/// Read the per-category bindings, keeping a default for any unusable entry.
fn parse_bindings(value: &serde_json::Value) -> crate::types::Bindings {
    let mut out = crate::types::Bindings::default();
    for (key, slot) in [
        ("ppt", &mut out.ppt),
        ("pdf", &mut out.pdf),
        ("docx", &mut out.docx),
        ("xls", &mut out.xls),
    ] {
        let Some(entry) = value.get(key) else { continue };
        if let Some(v) = entry.get("viewMode").and_then(|v| v.as_str()) {
            *slot = crate::types::CategoryBinding {
                view_mode: if v == "single-column" {
                    crate::types::ViewMode::SingleColumn
                } else {
                    crate::types::ViewMode::Slide
                },
                ..*slot
            };
        }
        if let Some(v) = entry.get("toolbarStyle").and_then(|v| v.as_str()) {
            *slot = crate::types::CategoryBinding {
                toolbar_style: if v == "fab" {
                    crate::types::ToolbarStyle::Fab
                } else {
                    crate::types::ToolbarStyle::Bar
                },
                ..*slot
            };
        }
        if let Some(v) = entry.get("navPosition").and_then(|v| v.as_str()) {
            let parsed = match v {
                "bottom" => Some(crate::types::NavPosition::Bottom),
                "side" => Some(crate::types::NavPosition::Side),
                // An unrecognised value is no override at all, so the app-wide default
                // stands rather than the category pinning a value the user never chose.
                _ => None,
            };
            slot.nav_position = parsed;
        }
        if let Some(v) = entry.get("toolbarAutoHide") {
            slot.toolbar_auto_hide = Some(parse_auto_hide(
                v,
                crate::types::AutoHideConfig::delay(crate::types::AUTO_HIDE_DEFAULT_SECONDS),
            ));
        }
        if let Some(v) = entry.get("sideNavAutoHide") {
            slot.side_nav_auto_hide = Some(parse_auto_hide(v, crate::types::AutoHideConfig::never()));
        }
        if let Some(v) = entry.get("keepToolbarInInkMode").and_then(|v| v.as_bool()) {
            slot.keep_toolbar_in_ink_mode = Some(v);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_when_json_is_empty() {
        let settings = parse_settings(&serde_json::json!({}));
        assert_eq!(settings.cache_budget_mb, 2048);
        assert!(settings.enable_transitions);
    }

    #[test]
    fn a_hand_edited_value_falls_back_per_field() {
        // One bad field must not discard the good ones beside it.
        let settings = parse_settings(&serde_json::json!({
            "cacheBudgetMb": "not a number",
            "navButtonPosition": "side"
        }));
        assert_eq!(settings.cache_budget_mb, 2048);
        assert_eq!(settings.nav_button_position, crate::types::NavPosition::Side);
    }

    #[test]
    fn unknown_enum_values_fall_back() {
        let settings = parse_settings(&serde_json::json!({ "inkOnExit": "maybe" }));
        assert_eq!(settings.ink_on_exit, crate::types::InkOnExit::Ask);
    }

    #[test]
    fn paging_buttons_default_to_the_side() {
        // A deck projected full screen has two free margins and one busy bottom edge, so
        // the paging buttons belong at the edge until the user says otherwise.
        assert_eq!(
            crate::types::AppSettings::default().nav_button_position,
            crate::types::NavPosition::Side
        );
        assert_eq!(
            parse_settings(&serde_json::json!({})).nav_button_position,
            crate::types::NavPosition::Side
        );
    }

    #[test]
    fn an_older_settings_file_gets_the_side_buttons_but_a_chosen_bar_keeps_them() {
        // The compatibility rule, in both directions. A file with no opinion predates the
        // field, so it follows the new default; a file that says "bottom" was written by
        // someone who picked the bar, and moving their buttons would be overriding them.
        let older = parse_settings(&serde_json::json!({
            "cacheBudgetMb": 512,
            "enableTransitions": false
        }));
        assert_eq!(older.nav_button_position, crate::types::NavPosition::Side);

        let chosen = parse_settings(&serde_json::json!({ "navButtonPosition": "bottom" }));
        assert_eq!(chosen.nav_button_position, crate::types::NavPosition::Bottom);

        let chosen_side = parse_settings(&serde_json::json!({ "navButtonPosition": "side" }));
        assert_eq!(chosen_side.nav_button_position, crate::types::NavPosition::Side);
    }

    #[test]
    fn patch_only_touches_the_fields_it_carries() {
        let mut settings = AppSettings::default();
        settings.cache_budget_mb = 512;
        apply_patch(
            &mut settings,
            SettingsPatch {
                ink_on_exit: Some(crate::types::InkOnExit::Keep),
                ..Default::default()
            },
        );
        assert_eq!(settings.cache_budget_mb, 512);
        assert_eq!(settings.ink_on_exit, crate::types::InkOnExit::Keep);
    }

    #[test]
    fn the_interface_font_size_survives_a_save_and_a_reload() {
        // A setting the UI can choose but the backend drops is worse than no setting: the
        // dropdown moves, the app does not change, and nothing reports a failure. This
        // pins the whole path — patch in, file out, file in.
        let mut settings = AppSettings::default();
        apply_patch(
            &mut settings,
            SettingsPatch {
                ui_font_size: Some(crate::types::UiFontSize::Large),
                ..Default::default()
            },
        );
        assert_eq!(settings.ui_font_size, crate::types::UiFontSize::Large);

        // Written to the file and read back.
        let json = serde_json::to_value(&settings).expect("serialises");
        let reloaded = parse_settings(&json);
        assert_eq!(reloaded.ui_font_size, crate::types::UiFontSize::Large);
    }

    #[test]
    fn an_unreadable_font_size_falls_back_rather_than_failing_the_file() {
        // A file from a newer build must not stop this one from starting.
        let settings = parse_settings(&serde_json::json!({ "uiFontSize": "enormous" }));
        assert_eq!(settings.ui_font_size, crate::types::UiFontSize::Normal);
        // And a file that predates the field keeps the size the app has always used.
        let older = parse_settings(&serde_json::json!({ "cacheBudgetMb": 512 }));
        assert_eq!(older.ui_font_size, crate::types::UiFontSize::Normal);
    }

    #[test]
    fn a_presentation_keeps_the_slide_view_and_a_document_does_not() {
        // The defaults are a product decision: a deck is presented, a document is read.
        let bindings = crate::types::Bindings::default();
        let ppt = bindings.for_category(crate::types::DocumentCategory::Ppt);
        assert_eq!(ppt.view_mode, crate::types::ViewMode::Slide);
        assert_eq!(ppt.toolbar_style, crate::types::ToolbarStyle::Bar);

        for category in [
            crate::types::DocumentCategory::Pdf,
            crate::types::DocumentCategory::Docx,
            crate::types::DocumentCategory::Xls,
        ] {
            let binding = bindings.for_category(category);
            assert_eq!(binding.view_mode, crate::types::ViewMode::SingleColumn);
            assert_eq!(binding.toolbar_style, crate::types::ToolbarStyle::Fab);
        }
    }

    #[test]
    fn one_broken_binding_does_not_reset_the_others() {
        let settings = parse_settings(&serde_json::json!({
            "bindings": {
                "ppt": { "viewMode": "single-column", "toolbarStyle": "fab" },
                "docx": { "viewMode": "nonsense" }
            }
        }));
        // The explicit values are honoured...
        assert_eq!(settings.bindings.ppt.view_mode, crate::types::ViewMode::SingleColumn);
        assert_eq!(settings.bindings.ppt.toolbar_style, crate::types::ToolbarStyle::Fab);
        // ...an unusable one falls back, and the untouched categories keep defaults.
        assert_eq!(settings.bindings.docx.view_mode, crate::types::ViewMode::Slide);
        assert_eq!(settings.bindings.pdf.view_mode, crate::types::ViewMode::SingleColumn);
    }

    #[test]
    fn the_toolbar_fades_and_the_side_buttons_stay() {
        // The defaults are a product decision: a bar across the bottom of a projected
        // frame is what an audience stares at, two small edge buttons are not.
        let settings = crate::types::AppSettings::default();
        assert_eq!(settings.toolbar_auto_hide.mode, crate::types::AutoHideMode::Delay);
        assert_eq!(settings.toolbar_auto_hide.seconds, 3);
        assert_eq!(settings.side_nav_auto_hide.mode, crate::types::AutoHideMode::Never);
    }

    #[test]
    fn a_delay_is_clamped_into_the_offered_range() {
        // The slider cannot produce 0 or 500, so neither can the file: a zero delay would
        // hide the bar before it finished animating in.
        let low = parse_settings(&serde_json::json!({
            "toolbarAutoHide": { "mode": "delay", "seconds": 0 }
        }));
        assert_eq!(low.toolbar_auto_hide.seconds, crate::types::AUTO_HIDE_MIN_SECONDS);

        let high = parse_settings(&serde_json::json!({
            "toolbarAutoHide": { "mode": "delay", "seconds": 500 }
        }));
        assert_eq!(high.toolbar_auto_hide.seconds, crate::types::AUTO_HIDE_MAX_SECONDS);
    }

    #[test]
    fn an_unusable_auto_hide_field_does_not_discard_the_good_one() {
        // Same rule as every other field here: fall back per field, not per object.
        let settings = parse_settings(&serde_json::json!({
            "sideNavAutoHide": { "mode": "sometimes", "seconds": 12 }
        }));
        // The mode is nonsense, so the side nav keeps its default...
        assert_eq!(settings.side_nav_auto_hide.mode, crate::types::AutoHideMode::Never);
        // ...but the delay beside it is still honoured.
        assert_eq!(settings.side_nav_auto_hide.seconds, 12);
    }

    #[test]
    fn an_older_settings_file_keeps_the_toolbar_delay() {
        // A file written before these fields existed has neither, and must not come back
        // with a toolbar pinned permanently to the screen.
        let settings = parse_settings(&serde_json::json!({ "cacheBudgetMb": 512 }));
        assert_eq!(settings.toolbar_auto_hide.mode, crate::types::AutoHideMode::Delay);
        assert_eq!(settings.side_nav_auto_hide.mode, crate::types::AutoHideMode::Never);
    }

    #[test]
    fn closing_to_tray_is_independent_of_autostart() {
        // Absent from the file means "hide on close", the behaviour this app has always
        // had; and the two switches must not move together.
        let defaults = parse_settings(&serde_json::json!({}));
        assert!(defaults.close_to_tray);
        assert!(!defaults.autostart);

        let tray_off = parse_settings(&serde_json::json!({ "closeToTray": false }));
        assert!(!tray_off.close_to_tray);
        assert!(!tray_off.autostart);

        let boot_only = parse_settings(&serde_json::json!({ "autostart": true }));
        assert!(boot_only.autostart);
        assert!(boot_only.close_to_tray, "autostart must not turn tray-hiding off");
    }

    #[test]
    fn element_settings_follow_the_promised_defaults() {
        // Moving is on by default; resize and rotate are off, because eight handles on a
        // classroom projector are noise until the presenter asks for them.
        let settings = parse_settings(&serde_json::json!({}));
        assert!(settings.allow_element_move);
        assert!(!settings.allow_element_transform);

        // A patch that carries only one of them leaves the other alone.
        let patched = parse_settings(&serde_json::json!({ "allowElementTransform": true }));
        assert!(patched.allow_element_transform);
        assert!(patched.allow_element_move);
    }

    #[test]
    fn the_exit_dialog_answer_survives_a_restart() {
        // The file is what a restart reads. Writing the value into the running settings
        // alone meant the answer was forgotten on the next launch.
        let saved = serde_json::json!({
            "keepElementMove": true,
            "keepElementScale": true
        });
        let loaded = parse_settings(&saved);
        assert!(loaded.keep_element_move);
        assert!(loaded.keep_element_scale);

        // A file written before the option existed keeps the default: not kept.
        let older = parse_settings(&serde_json::json!({}));
        assert!(!older.keep_element_move);
        assert!(!older.keep_element_scale);
    }

    #[test]
    fn a_patch_clamps_the_delay_it_carries() {
        let mut settings = AppSettings::default();
        apply_patch(
            &mut settings,
            SettingsPatch {
                side_nav_auto_hide: Some(crate::types::AutoHideConfig {
                    mode: crate::types::AutoHideMode::Always,
                    seconds: 0,
                }),
                ..Default::default()
            },
        );
        assert_eq!(settings.side_nav_auto_hide.mode, crate::types::AutoHideMode::Always);
        assert_eq!(settings.side_nav_auto_hide.seconds, crate::types::AUTO_HIDE_MIN_SECONDS);
        // The other config is untouched by a patch that does not carry it.
        assert_eq!(settings.toolbar_auto_hide.mode, crate::types::AutoHideMode::Delay);
    }

    #[test]
    fn toolbar_opacity_is_clamped_into_the_offered_range() {
        // A slider cannot produce 0 or 200, so neither can the file: 0 would make the bar
        // invisible, and past 100 there is nothing left to be opaque.
        let low = parse_settings(&serde_json::json!({ "toolbarOpacity": 0 }));
        assert_eq!(low.toolbar_opacity, crate::types::MIN_TOOLBAR_OPACITY);

        let high = parse_settings(&serde_json::json!({ "toolbarOpacity": 500 }));
        assert_eq!(high.toolbar_opacity, 100);

        let kept = parse_settings(&serde_json::json!({ "toolbarOpacity": 60 }));
        assert_eq!(kept.toolbar_opacity, 60);
    }

    #[test]
    fn an_older_settings_file_keeps_the_default_opacity() {
        // A file written before this field existed must not come back with an invisible
        // or fully opaque toolbar.
        let settings = parse_settings(&serde_json::json!({ "cacheBudgetMb": 512 }));
        assert_eq!(settings.toolbar_opacity, crate::types::DEFAULT_TOOLBAR_OPACITY);
    }

    #[test]
    fn a_patch_clamps_the_opacity_it_carries() {
        let mut settings = AppSettings::default();
        apply_patch(
            &mut settings,
            SettingsPatch {
                toolbar_opacity: Some(1),
                ..Default::default()
            },
        );
        assert_eq!(settings.toolbar_opacity, crate::types::MIN_TOOLBAR_OPACITY);
    }

    #[test]
    fn autostart_defaults_to_off() {
        // Starting with the OS is a decision the user makes, not one the app makes.
        assert!(!crate::types::AppSettings::default().autostart);
        assert!(!parse_settings(&serde_json::json!({})).autostart);
        assert!(parse_settings(&serde_json::json!({ "autostart": true })).autostart);
    }

    #[test]
    fn a_fixed_window_size_is_off_until_a_file_says_otherwise() {
        // An older file has no opinion, so it must keep opening at the remembered size.
        let older = parse_settings(&serde_json::json!({ "cacheBudgetMb": 512 }));
        assert!(!older.fixed_window_size.enabled);
        assert_eq!(older.fixed_window_size.width, crate::types::DEFAULT_WINDOW_WIDTH);
        assert_eq!(older.fixed_window_size.height, crate::types::DEFAULT_WINDOW_HEIGHT);
        assert!(!older.fixed_window_size.apply_on_unminimize);
    }

    #[test]
    fn a_fixed_window_size_is_read_from_camel_case() {
        let settings = parse_settings(&serde_json::json!({
            "fixedWindowSize": {
                "enabled": true,
                "width": 800,
                "height": 600,
                "applyOnUnminimize": true
            }
        }));
        assert!(settings.fixed_window_size.enabled);
        assert_eq!(settings.fixed_window_size.width, 800);
        assert_eq!(settings.fixed_window_size.height, 600);
        assert!(settings.fixed_window_size.apply_on_unminimize);
    }

    #[test]
    fn a_fixed_window_size_is_clamped_when_it_is_read() {
        // A hand-edited file cannot put the window below the floor or past the sanity bound.
        let tiny = parse_settings(&serde_json::json!({
            "fixedWindowSize": { "enabled": true, "width": 10, "height": 10 }
        }));
        assert_eq!(tiny.fixed_window_size.width, crate::types::MIN_WINDOW_WIDTH);
        assert_eq!(tiny.fixed_window_size.height, crate::types::MIN_WINDOW_HEIGHT);

        let huge = parse_settings(&serde_json::json!({
            "fixedWindowSize": { "enabled": true, "width": 99999, "height": 99999 }
        }));
        assert_eq!(huge.fixed_window_size.width, crate::types::MAX_FIXED_WINDOW_SIZE);
        assert_eq!(huge.fixed_window_size.height, crate::types::MAX_FIXED_WINDOW_SIZE);
    }

    #[test]
    fn a_bad_fixed_window_field_does_not_discard_the_good_ones() {
        // Same per-field rule as every other object here.
        let settings = parse_settings(&serde_json::json!({
            "fixedWindowSize": { "enabled": true, "width": "wide", "height": 500 }
        }));
        assert!(settings.fixed_window_size.enabled);
        assert_eq!(settings.fixed_window_size.width, crate::types::DEFAULT_WINDOW_WIDTH);
        assert_eq!(settings.fixed_window_size.height, 500);
    }

    #[test]
    fn a_patch_clamps_the_fixed_window_size_it_carries() {
        let mut settings = AppSettings::default();
        apply_patch(
            &mut settings,
            SettingsPatch {
                fixed_window_size: Some(crate::types::FixedWindowSize {
                    enabled: true,
                    width: 0,
                    height: 0,
                    apply_on_unminimize: true,
            x: None,
            y: None,
                }),
                ..Default::default()
            },
        );
        assert!(settings.fixed_window_size.enabled);
        assert_eq!(settings.fixed_window_size.width, crate::types::MIN_WINDOW_WIDTH);
        assert_eq!(settings.fixed_window_size.height, crate::types::MIN_WINDOW_HEIGHT);
        assert!(settings.fixed_window_size.apply_on_unminimize);
    }

    #[test]
    fn fixed_window_coordinates_round_trip_through_saved_json() {
        let settings = parse_settings(&serde_json::json!({
            "fixedWindowSize": {
                "enabled": true,
                "width": 800,
                "height": 600,
                "applyOnUnminimize": true,
                "x": 120,
                "y": -45
            }
        }));
        assert_eq!(settings.fixed_window_size.x, Some(120));
        assert_eq!(settings.fixed_window_size.y, Some(-45));
        let saved = serde_json::to_value(&settings).expect("settings serialize");
        assert_eq!(saved["fixedWindowSize"]["x"], 120);
        assert_eq!(saved["fixedWindowSize"]["y"], -45);
        let reloaded = parse_settings(&saved);
        assert_eq!(reloaded.fixed_window_size.x, Some(120));
        assert_eq!(reloaded.fixed_window_size.y, Some(-45));
        assert!(reloaded.fixed_window_size.apply_on_unminimize);
    }
}
