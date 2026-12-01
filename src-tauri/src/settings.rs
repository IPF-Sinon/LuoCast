//! Persisted preferences.
//!
//! OWNER: lead
//!
//! Settings are a plain JSON file. A hand-edited file must never break the app, so
//! parsing falls back per field rather than failing the whole load.

use std::path::PathBuf;
use tauri::AppHandle;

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

/// Apply a partial update and persist it.
pub fn save(app: &AppHandle, patch: SettingsPatch) -> AppSettings {
    let mut current = load(app);
    apply_patch(&mut current, patch);
    let path = settings_path(app);
    if let Some(dir) = path.parent() {
        let _ = crate::paths::ensure_dir(dir);
    }
    if let Ok(text) = serde_json::to_string_pretty(&current) {
        let _ = std::fs::write(&path, text);
    }
    current
}

/// Merge a patch into settings.
pub fn apply_patch(current: &mut AppSettings, patch: SettingsPatch) {
    if let Some(v) = patch.lo_path_override {
        current.lo_path_override = v;
    }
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
    if let Some(v) = patch.bindings {
        current.bindings = v;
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
    if let Some(v) = patch.palm_threshold {
        // Clamped rather than rejected: a slider that can produce 0 would turn every touch
        // into a palm, and one that can produce 400 would never fire. The range is the one the
        // settings slider offers, so the file and the UI cannot disagree.
        current.palm_threshold = v.clamp(16, 80);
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
}

/// Read settings from arbitrary JSON, keeping a default for anything unusable.
pub fn parse_settings(value: &serde_json::Value) -> AppSettings {
    let mut out = AppSettings::default();
    if let Some(v) = value.get("loPathOverride").and_then(|v| v.as_str()) {
        out.lo_path_override = v.to_string();
    }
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
    if let Some(window) = value.get("window") {
        out.window = parse_window(window);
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
    fn autostart_defaults_to_off() {
        // Starting with the OS is a decision the user makes, not one the app makes.
        assert!(!crate::types::AppSettings::default().autostart);
        assert!(!parse_settings(&serde_json::json!({})).autostart);
        assert!(parse_settings(&serde_json::json!({ "autostart": true })).autostart);
    }
}
