//! Tauri 2 shell for the player.
//!
//! The renderer is the existing React app, unchanged in behaviour. This crate replaces
//! the Electron main process: it serves deck assets over custom protocols, indexes
//! OOXML for the native renderer, drives LibreOffice for everything else, and owns
//! settings and annotations on disk.
//!
//! Module ownership is deliberately one file per concern so the pieces can be worked
//! on without touching each other:
//!
//! - types        shared shapes mirrored to the renderer
//! - detect       what a file is, by content
//! - zip_vfs      random access into a ZIP without extracting it
//! - protocol     deck:// and pptx:// with Range support
//! - index_parse  OOXML presentation index
//! - spreadsheet  native .xls / .xlsx / .csv parsing, with no engine
//! - engine_*     locating, probing, downloading, and running LibreOffice
//! - convert      the conversion pipeline and its cache
//! - settings     persisted preferences
//! - ink          per-deck annotations
//! - open_progress  staged open events, keyed by file path
//! - snapshot     one slide as a PNG, or as a one-picture HTML page
//! - commands     the IPC surface

pub mod commands;
pub mod deck_id;
pub mod detect;
pub mod fonts;
pub mod index_parse;
pub mod ink;
pub mod log;
pub mod open_progress;
pub mod paths;
pub mod protocol;
pub mod recent_docs;
pub mod settings;
pub mod snapshot;
pub mod spreadsheet;
pub mod types;
pub mod updater;
pub mod wps;
pub mod window_state;
pub mod xls_geometry;

/// The version this build reports, from Cargo.toml.
///
/// One source: the release workflow already refuses a tag that disagrees with the three
/// version files, so reading it from the crate means the app cannot claim a version the
/// packaging did not produce.
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub mod zip_vfs;

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};


/// Whether the tray icon exists.
///
/// Closing the window only hides it when there is a tray to bring it back from. Without
/// this guard a failed tray build would leave the app running with no window and no way
/// to reach it: the process would have to be killed from Task Manager.
static TRAY_READY: AtomicBool = AtomicBool::new(false);

/// Command-line switch that means "preload, do not show a window".
///
/// The login autostart entry is registered with it, so booting the machine puts a warm
/// webview in the tray and a later double-click only has to reveal it.
const SILENT_FLAG: &str = "--silent";

/// Labels the tray menu items are addressed by. Kept as constants so the handler and
/// the builder cannot drift apart on a typo.
const TRAY_SHOW: &str = "tray-show";
const TRAY_AUTOSTART: &str = "tray-autostart";
const TRAY_QUIT: &str = "tray-quit";

/// Set once the renderer has answered the close request.
///
/// The reply closes the window again, which fires CloseRequested a second time; without
/// this flag that second close would ask the same question and the app could never exit.
static CLOSE_CONFIRMED: AtomicBool = AtomicBool::new(false);

/// Start the app.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before anything else: a release build aborts on panic and has no console, so a
    // crash during startup would otherwise leave no trace at all.
    log::install_panic_hook();

    // A stable AppUserModelID, so the Windows shell files the recent-document entries and
    // the taskbar Jump List under LuoCast.  No-op outside Windows.
    recent_docs::set_app_user_model_id();

    // The data root is resolved before the logger is pointed at a file and before settings are
    // loaded: every path below reads and writes through paths::, and a portable build must not
    // touch the install location even once. The answer is kept for bootstrap and the settings
    // sheet to report.
    let data_root = paths::prepare_for_launch();
    if !data_root.path.is_empty() {
        log::set_file(
            std::path::PathBuf::from(&data_root.path)
                .join("config")
                .join("ppt-player.log"),
        );
    }
    crate::logln!(
        "[paths] data root mode={:?} path={} created={} migrated={} error={:?}",
        data_root.mode,
        data_root.path,
        data_root.created,
        data_root.migrated,
        data_root.error
    );

    let argv: Vec<String> = std::env::args().skip(1).collect();
    // Read before anything consumes argv: a silent launch is the autostart entry, and
    // it must not put a window in front of whatever the user is doing at login.
    let silent = is_silent_launch(&argv);
    let pending = paths::pending_open_path_from_args(argv);

    tauri::Builder::default()
        // A second launch must focus the existing window and hand it the file, which
        // is what Electron's second-instance event did. Without this the app either
        // opens twice or silently drops the file.
        //
        // This is also the whole point of the preload: the process that ran at login
        // already paid for WebView2 startup, so the launch the user makes is this
        // callback plus a window that was built in the background.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            reveal_main_window(app);
            // The second launch's arguments, minus the program itself: the file it
            // names is what the user actually asked for.
            if let Some(file) = paths::pending_open_path_from_args(without_own_exe(argv)) {
                let _ = app.emit("app:open-external", file);
            }
        }))
        // Registered without arguments: the login entry carries "--silent", which the
        // plugin appends to the executable path it writes.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![SILENT_FLAG]),
        ))
        .manage(commands::AppState::new(pending))
        .register_uri_scheme_protocol("deck", |ctx, request| {
            protocol::handle_deck(ctx.app_handle(), &request)
        })
        .register_uri_scheme_protocol("pptx", |ctx, request| {
            protocol::handle_pptx(ctx.app_handle(), &request)
        })
        // The user's own home page assets. Serving them over http is what lets a local
        // .html load its own css and images at all.
        .register_uri_scheme_protocol("home", |ctx, request| {
            protocol::handle_home(ctx.app_handle(), &request)
        })
        .invoke_handler(tauri::generate_handler![
            commands::probe,
            commands::open,
            commands::open_native,
            commands::open_spreadsheet,
            commands::close_deck,
            commands::report_metrics,
            commands::pick_file,
            commands::pick_image,
            commands::pick_home_html,
            commands::set_fullscreen,
            commands::is_fullscreen,
            commands::deck_url,
            commands::deck_raw_url,
            commands::pptx_url,
            commands::enter_playback,
            commands::exit_playback,
            commands::load_ink,
            commands::save_ink,
            commands::get_settings,
            commands::set_settings,
            commands::get_data_root,
            commands::bootstrap,
            commands::open_log,
            commands::reveal_cache,
            commands::clear_cache,
            commands::open_url,
            commands::open_path_externally,
            commands::open_in_wps,
            commands::pick_wps_executable,
            commands::report_ready,
            // Saving a snapshot owns its own dialog, its own template and its own
            // byte-level checks, so the command lives with them rather than here.
            crate::snapshot::save_slide_snapshot,
            commands::get_autostart,
            commands::set_autostart,
            commands::reset_window_layout,
            commands::get_current_window_geometry,
            commands::minimize_window,
            commands::restore_window,
            commands::hide_to_tray,
            fonts::list_font_packs,
            fonts::install_font_pack,
            commands::record_recent_file,
            commands::get_update_status,
            commands::check_for_updates,
            commands::open_update_page,
            commands::exit_app,
        ])
        .setup(move |app| {
            log::init(app.handle());

            // The main window is declared with "create": false so it is built here instead
            // of by the runtime. That is what lets a portable build point WebView2's own
            // profile (localStorage, cache) at LuoCastData beside the executable; without
            // it WebView2 would keep that data under the install profile.
            let window = {
                let config = app
                    .config()
                    .app
                    .windows
                    .iter()
                    .find(|w| w.label == "main")
                    .cloned()
                    .ok_or("the main window declared in tauri.conf.json is missing")?;
                let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
                if let Some(dir) = paths::webview_data_dir() {
                    let _ = std::fs::create_dir_all(&dir);
                    builder = builder.data_directory(dir);
                }
                builder.build()?
            };

            // Put the window back before it is shown, so it never appears in one place and
            // then jumps to another.
            //
            // The window is declared with "visible": false for exactly this reason. Without
            // it the runtime showed the window at the config's 1100x720 the moment it was
            // created, and the restore below then resized it — so a launch showed a large
            // window for a frame or two and then snapped to the remembered size. Keeping it
            // hidden until the geometry is settled makes the first visible frame the correct
            // one. The show happens at the end of setup, where the silent-launch decision
            // already lived.
            // A launch is only restored at the remembered size when the user keeps that
            // preference on. Turning it off is how someone gets a predictable window after
            // the remembered one became inconvenient.
            let loaded = settings::load(app.handle());
            // The fixed size is cached for the window event handler and beats the remembered
            // size when it is on. Turning "remember window size" off only stops the remembered
            // geometry being used; a fixed size is a separate decision and still applies.
            window_state::set_fixed_size(loaded.fixed_window_size);
            let geometry = window_state::resolve_startup_geometry(
                loaded.remember_window_size,
                &loaded.window,
                loaded.fixed_window_size,
            );
            window_state::restore(&window, &geometry);

            let handle = app.handle().clone();
            let geometry_handle = app.handle().clone();
            window.on_window_event(move |event| match event {
                // Closing the window hides it only when the app is set to start with
                // the system. That is the case where a warm process is worth keeping:
                // the next class begins with a double-click, and paying WebView2 startup
                // again is the cost the preload exists to avoid.
                //
                // With autostart off — the default — the X button exits. A program that
                // will not close unless the user finds the tray is a program people
                // describe as "it won't quit".
                //
                // The tray must also exist: hiding with no tray would leave a running
                // process nobody can reach.
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    let keep_running = should_keep_running(
                        TRAY_READY.load(Ordering::Relaxed),
                        settings::load(&handle).close_to_tray,
                    );
                    // Write the geometry now: the debounced write may still be waiting, and
                    // a window closed inside that 400ms window would otherwise reopen at the
                    // size it had before the last resize.
                    window_state::flush(&handle);
                    if keep_running {
                        api.prevent_close();
                        // Ask the renderer before hiding: it may need to show the unsaved
                        // prompt first. Hiding here made that prompt unreachable until the
                        // window was opened again. The renderer calls hide_to_tray once
                        // the close-tabs decision has been made; cancelling leaves the
                        // window state untouched.
                        let _ = handle.emit("app:tray-hide-request", ());
                        return;
                    }

                    // A real exit. Annotations drawn but not yet written live only in the
                    // renderer, so closing here would destroy them with no chance to say
                    // otherwise. The window is kept open and the UI is asked; it replies
                    // through exit_app once it has decided.
                    //
                    // The guard is what stops a loop: exit_app closes the window again, and
                    // without it that second close would ask the same question forever.
                    //
                    // Read it, never set it. Setting it here meant the flag stayed true after
                    // the reader answered "cancel", so the next close skipped the prompt and
                    // quit — losing annotations that had only ever existed in memory. Only
                    // exit_app sets it, and only once the exit is actually agreed.
                    if CLOSE_CONFIRMED.load(Ordering::SeqCst) {
                        return;
                    }
                    api.prevent_close();
                    let _ = handle.emit("app:close-request", ());
                }
                // The window changing size or focus is a window fact, not a show fact.
                // Reporting it as a show change is what made leaving fullscreen end a
                // presentation, and what made a show start because the window happened to
                // be fullscreen when focus moved.
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_) => {
                    commands::emit_window_state(&handle);
                    // The geometry is recorded here as well as on Moved, because resizing
                    // from a corner emits Resized without Moved.
                    if let Some(w) = geometry_handle.get_webview_window("main") {
                        // A window that has just come back from minimized may have been put
                        // back at whatever size it had, which is not necessarily the fixed
                        // size. Reapply it before recording, so the transient size is not
                        // written down as a choice the user made.
                        let restored = window_state::note_minimized(
                            !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false),
                        );
                        if restored {
                            // Restoring from either the taskbar minimize or the X-button
                            // hide-to-tray applies the fixed window when requested.
                            window_state::reapply_fixed_on_unminimize(&w);
                        }
                        window_state::remember(&w);
                        window_state::schedule_save(&geometry_handle);
                    }
                }
                tauri::WindowEvent::Moved(_) => {
                    if let Some(w) = geometry_handle.get_webview_window("main") {
                        window_state::remember(&w);
                        window_state::schedule_save(&geometry_handle);
                    }
                }
                _ => {}
            });

            // The tray is the only way back to a hidden window, so it is built on every
            // launch, not just a silent one, and before the window is hidden: hiding
            // first would leave the process unreachable if the tray then failed.
            build_tray(app.handle());

            // A launch that names a file has to end up visible whatever the flag said:
            // the shell only passes a path because the user asked for that file, and
            // opening it into a window nobody can see looks like nothing happened. A
            // launch with no tray to sit in has to be visible for the same reason.
            let show_window = !silent
                || !TRAY_READY.load(Ordering::Relaxed)
                || app.state::<commands::AppState>().has_pending_open();

            // The window is shown from setup rather than left to the runtime: a silent
            // launch has to come up with nothing on screen, and there is no supported
            // way to stop a declared window from being created, only to keep it out of
            // sight.
            if show_window {
                let _ = window.show();
                let _ = window.set_focus();
            } else {
                let _ = window.hide();
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run the app");
}

/// Whether closing the window should hide it instead of ending the process.
///
/// Split out from the window handler so the rule is testable: getting it backwards is
/// either an app that cannot be closed, or a preload that dies on the first close and
/// pays WebView2 startup again for the next class.
fn should_keep_running(tray_ready: bool, close_to_tray: bool) -> bool {
    // Closing hides only when the user asked it to, and only when there is a tray to
    // bring the window back from. Autostart no longer decides this: it is a separate
    // preference, and coupling the two made one switch silently change the other.
    tray_ready && close_to_tray
}

/// Whether a switch is present on a command line.
///
/// Exact match, not a prefix: a launch must not be treated as silent because some other
/// switch happens to start with the same text.
fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().any(|arg| arg == flag)
}

/// Whether this process was started by the login entry rather than by the user.
///
/// Split out from run() so the rule is testable: getting it backwards means either a
/// window in the user's face at every login, or a preload that never appears when the
/// user does ask for it.
fn is_silent_launch(args: &[String]) -> bool {
    has_flag(args, SILENT_FLAG)
}

/// Drop the program itself from a command line.
///
/// The single-instance plugin hands over the raw arguments of the second launch, and
/// whether the program path is among them is a detail of the plugin rather than of this
/// app. The executable is an existing file, so pending_open_path_from_args would
/// otherwise return it as the deck to open; removing it is a no-op when it is absent.
fn without_own_exe(args: Vec<String>) -> Vec<String> {
    let exe = std::env::current_exe().ok();
    args.into_iter()
        .filter(|arg| match &exe {
            Some(exe) => std::path::Path::new(arg) != exe.as_path(),
            None => true,
        })
        .collect()
}

/// Bring the main window back, whether it was hidden, minimised, or never shown.
///
/// Both callers are outside the UI: the single-instance callback and the tray. A
/// window that was hidden at a silent launch is not minimised, so unminimize alone
/// leaves it invisible, which is why show() and focus are unconditional here.
pub fn reveal_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        log::write("[window] no main window to reveal");
        return;
    };
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    // The reveal is the restore point for the tray-minimize state. Event ordering can
    // report focus before visibility or before the minimized flag clears, so clear that
    // state here and apply the fixed size/position directly, with a short retry for the
    // Windows restore animation overriding the first placement.
    window_state::note_minimized(false);
    window_state::reapply_fixed_on_unminimize(&window);
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(120));
        if let Some(window) = handle.get_webview_window("main") {
            if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
                window_state::reapply_fixed_on_unminimize(&window);
            }
        }
    });
}

/// Build the tray icon and its menu.
///
/// Nothing here is allowed to fail the launch: a missing tray is a degraded app, not a
/// dead one, and the CI smoke test would otherwise read a tray problem as a startup
/// panic. Every failure path is logged and swallowed.
fn build_tray(app: &AppHandle) {
    // The checkbox is moved into the handler rather than looked up by id at click
    // time: the menu is owned by the runtime, and the item handle is the only thing
    // that can be re-ticked without a lookup that may return nothing.
    let (menu, autostart_tick) = match tray_menu(app) {
        Ok(parts) => parts,
        Err(err) => {
            log::write(&format!("[tray] menu unavailable: {err}"));
            return;
        }
    };

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        // The menu is the interface; a left click would otherwise show it too and the
        // second click would look like nothing happened.
        .show_menu_on_left_click(false)
        // event.id is MenuId(pub String), so .0 is the id string itself. Reading the
        // field avoids depending on which AsRef impls MenuId happens to carry.
        .on_menu_event(move |app, event| {
            handle_menu_event(app, event.id.0.as_str(), &autostart_tick)
        })
        // A left click is the second way back to a hidden window; the menu itself is
        // on the right button (show_menu_on_left_click is off above).
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                ..
            } = event
            {
                reveal_main_window(tray.app_handle());
            }
        });

    // The icon is the app's own, taken from the bundle rather than from a second file
    // that could drift. Without it the tray entry is an invisible hit target.
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    match builder.build(app) {
        Ok(_) => TRAY_READY.store(true, Ordering::Relaxed),
        Err(err) => log::write(&format!("[tray] could not build the tray icon: {err}")),
    }
}

/// The tray menu: show the window, toggle autostart, quit.
///
/// The checkbox is returned alongside the menu so its handler can redraw it.
fn tray_menu(app: &AppHandle) -> tauri::Result<(Menu<Wry>, CheckMenuItem<Wry>)> {
    let show = MenuItem::with_id(app, TRAY_SHOW, "显示主窗口", true, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(
        app,
        TRAY_AUTOSTART,
        "开机自启动",
        true,
        commands::autostart_enabled(app),
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, TRAY_QUIT, "完全退出", true, None::<&str>)?;
    let sep_a = PredefinedMenuItem::separator(app)?;
    let sep_b = PredefinedMenuItem::separator(app)?;

    // Built by appending rather than through Menu::with_items: that takes one item type
    // for the whole slice, and these are three (MenuItem, CheckMenuItem,
    // PredefinedMenuItem). append takes &dyn IsMenuItem, so the coercion is explicit.
    let menu = Menu::new(app)?;
    menu.append(&show)?;
    menu.append(&sep_a)?;
    menu.append(&autostart)?;
    menu.append(&sep_b)?;
    menu.append(&quit)?;
    Ok((menu, autostart))
}

/// What a tray menu item does.
///
/// The checkbox is never trusted for the new value: the registration is re-read after
/// the write, so a refused write leaves the tick showing the state that is actually in
/// effect rather than the one that was asked for.
fn handle_menu_event(app: &AppHandle, id: &str, autostart_item: &CheckMenuItem<Wry>) {
    match id {
        TRAY_SHOW => reveal_main_window(app),
        TRAY_AUTOSTART => {
            // A menu click does not toggle a check item on its own, so the new value is
            // the opposite of the state on disk rather than of whatever the tick shows.
            let wanted = !commands::autostart_enabled(app);
            let actual = commands::set_autostart_state(app, wanted);
            let _ = autostart_item.set_checked(actual);
            // Turning autostart off takes away the reason a hidden window was allowed to
            // stay hidden. If it is hidden now, nothing would ever bring it back except
            // this menu, so it is shown.
            if !actual {
                if let Some(window) = app.get_webview_window("main") {
                    if !window.is_visible().unwrap_or(true) {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                }
            }
        }
        // Not window.close(): that would be caught by the hide-on-close handler and the
        // app would never exit.
        TRAY_QUIT => {
            // Route tray quit through the same unsaved-changes queue as closing the window.
            reveal_main_window(app);
            let _ = app.emit("app:close-request", ());
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_window_below_the_minimum_falls_back_to_the_default_size() {
        // A window too small to hold the UI is worse than a fresh default, and the user
        // cannot fix it because the controls are not visible.
        let parsed = crate::settings::parse_window_for_test(&serde_json::json!({
            "width": 100,
            "height": 80
        }));
        assert_eq!(parsed.width, crate::types::DEFAULT_WINDOW_WIDTH);
        assert_eq!(parsed.height, crate::types::DEFAULT_WINDOW_HEIGHT);
    }

    #[test]
    fn a_window_at_the_new_minimum_is_kept() {
        // The floor moved from 720x500 to 480x360. A stored 480x360 has to survive, or a
        // window the user deliberately shrank reopens at the default size.
        let parsed = crate::settings::parse_window_for_test(&serde_json::json!({
            "width": 480,
            "height": 360
        }));
        assert_eq!(parsed.width, 480);
        assert_eq!(parsed.height, 360);
    }

    #[test]
    fn a_window_just_below_the_new_minimum_falls_back() {
        // The other side of the same boundary: 479x359 is not a usable window and must not
        // be obeyed just because it is larger than the old 100x80 case.
        let parsed = crate::settings::parse_window_for_test(&serde_json::json!({
            "width": 479,
            "height": 359
        }));
        assert_eq!(parsed.width, crate::types::DEFAULT_WINDOW_WIDTH);
        assert_eq!(parsed.height, crate::types::DEFAULT_WINDOW_HEIGHT);
    }

    #[test]
    fn a_valid_window_size_and_position_are_kept() {
        let parsed = crate::settings::parse_window_for_test(&serde_json::json!({
            "width": 1600,
            "height": 900,
            "x": 120,
            "y": 80,
            "maximized": true
        }));
        assert_eq!(parsed.width, 1600);
        assert_eq!(parsed.height, 900);
        assert_eq!(parsed.x, Some(120));
        assert_eq!(parsed.y, Some(80));
        assert!(parsed.maximized);
    }

    #[test]
    fn a_saved_position_is_stored_even_when_no_monitor_claims_it() {
        // Whether the monitor still exists is a question for startup, not for the file.
        let parsed = crate::settings::parse_window_for_test(&serde_json::json!({
            "width": 960,
            "height": 640,
            "x": -3000,
            "y": 2400
        }));
        assert_eq!(parsed.x, Some(-3000));
        assert_eq!(parsed.y, Some(2400));
    }

    #[test]
    fn a_window_overlapping_a_monitor_counts_as_visible() {
        // Overlap rather than containment: a window taller than the screen still belongs on
        // that screen.
        assert!(crate::window_state::overlaps(100, 100, 800, 600, 0, 0, 1920, 1080));
        // Mostly off the right edge but the title bar is still reachable.
        assert!(crate::window_state::overlaps(1800, 100, 800, 600, 0, 0, 1920, 1080));
    }

    #[test]
    fn a_window_entirely_off_every_monitor_does_not() {
        // The monitor was unplugged. Restoring this puts the window where nobody can see it,
        // which looks exactly like the app failing to start.
        assert!(!crate::window_state::overlaps(-3000, 2400, 800, 600, 0, 0, 1920, 1080));
        assert!(!crate::window_state::overlaps(5000, 5000, 800, 600, 0, 0, 1920, 1080));
    }

    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn closing_exits_unless_autostart_is_on() {
        // The default: no autostart, so the X button ends the process. A program that
        // will not close is a program people call broken.
        assert!(!should_keep_running(true, false));
        assert!(!should_keep_running(false, false));

        // With autostart on, the warm process is the point and closing hides it.
        assert!(should_keep_running(true, true));

        // But never into a process with no way back: no tray, no hiding.
        assert!(!should_keep_running(false, true));
    }

    #[test]
    fn the_login_entry_is_the_only_silent_launch() {
        // The plugin appends this switch to the login entry it writes, so a launch
        // without it is the user asking to see the app and must not be hidden.
        assert!(is_silent_launch(&args(&["--silent"])));
        assert!(!is_silent_launch(&args(&[])));
        assert!(!is_silent_launch(&args(&["C:\\decks\\a.pptx"])));
        // Substring matching would hide the window on any switch that merely starts
        // with the same text, which is the kind of bug that only shows up at login.
        assert!(!is_silent_launch(&args(&["--silent-start"])));
    }

    #[test]
    fn a_deck_named_like_the_switch_is_still_a_deck() {
        // The path is compared whole, so a file whose name matches the switch is a
        // path like any other rather than a launch mode.
        assert!(!is_silent_launch(&args(&["C:\\decks\\--silent"])));
    }

    #[test]
    fn the_second_launch_does_not_offer_its_own_exe_as_a_deck() {
        // The plugin's argv may or may not start with the program path; if it does and
        // it is left in, the app opens its own executable as if it were a presentation.
        let exe = std::env::current_exe().unwrap().to_string_lossy().to_string();
        let cleaned = without_own_exe(args(&[exe.as_str(), "C:\\decks\\a.pptx"]));
        assert_eq!(cleaned, args(&["C:\\decks\\a.pptx"]));
        // A command line without it is untouched.
        assert_eq!(
            without_own_exe(args(&["C:\\decks\\a.pptx"])),
            args(&["C:\\decks\\a.pptx"])
        );
    }
}
