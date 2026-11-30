//! Remembering where the window was.
//!
//! Two things make this less trivial than it looks:
//!
//! 1. The window reports Resized for a lot of reasons that are not "the user chose a size".
//!    Entering fullscreen resizes it to the screen; minimising resizes it to nothing. Writing
//!    those down would leave the next launch opening fullscreen-sized or invisible, so they
//!    are skipped rather than saved and filtered later.
//!
//! 2. A saved position can point at a monitor that is no longer plugged in. Restoring it
//!    verbatim puts the window somewhere the user cannot see, which looks like the app
//!    failing to start.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::types::{WindowState, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH};

/// How long the window has to sit still before its geometry is written.
///
/// Dragging a window produces a Resized and a Moved per frame; without this the settings file
/// would be rewritten hundreds of times a second.
const WRITE_DELAY: Duration = Duration::from_millis(400);

/// Set while a write is scheduled, so a burst of events schedules one write, not hundreds.
static PENDING: AtomicBool = AtomicBool::new(false);

/// The last geometry worth saving. Held here so the delayed write does not have to ask the
/// window again — by then it may have moved on, or be gone.
static LAST: Mutex<Option<WindowState>> = Mutex::new(None);

/// Record the window's current geometry, unless it is in a state that must not be saved.
///
/// Returns early while fullscreen or minimised: those are not the geometry the user chose.
pub fn remember(window: &WebviewWindow) {
    if window.is_fullscreen().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return;
    }

    // A maximized window reports the size it fills, not the size it will return to. Storing
    // that size would make "unmaximize after restart" impossible — the window would come back
    // full-screen-sized with no memory of the smaller box.
    let maximized = window.is_maximized().unwrap_or(false);
    let (size, position) = if maximized {
        let previous = LAST.lock().ok().and_then(|slot| slot.clone());
        match previous {
            Some(prev) if !prev.maximized => (
                PhysicalSize::new(prev.width, prev.height),
                prev.x.zip(prev.y).map(|(x, y)| PhysicalPosition::new(x, y)),
            ),
            _ => {
                // Nothing smaller was ever recorded: keep the declared default size and only
                // remember that the window was maximized.
                let state = WindowState {
                    maximized: true,
                    ..WindowState::default()
                };
                store(state);
                return;
            }
        }
    } else {
        match (window.inner_size(), window.outer_position()) {
            (Ok(size), Ok(pos)) => (size, Some(pos)),
            (Ok(size), Err(_)) => (size, None),
            _ => return,
        }
    };

    if size.width < MIN_WINDOW_WIDTH || size.height < MIN_WINDOW_HEIGHT {
        return;
    }

    store(WindowState {
        width: size.width,
        height: size.height,
        x: position.map(|p| p.x),
        y: position.map(|p| p.y),
        maximized,
    });
}

fn store(state: WindowState) {
    if let Ok(mut slot) = LAST.lock() {
        *slot = Some(state);
    }
}

/// Write the remembered geometry, coalescing a burst of events into one write.
pub fn schedule_save(app: &AppHandle) {
    if PENDING.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(WRITE_DELAY);
        PENDING.store(false, Ordering::SeqCst);
        flush(&handle);
    });
}

/// Write whatever geometry is currently held.
pub fn flush(app: &AppHandle) {
    let Some(state) = LAST.lock().ok().and_then(|slot| slot.clone()) else {
        return;
    };
    let patch = crate::types::SettingsPatch {
        window: Some(state),
        ..Default::default()
    };
    crate::settings::save(app, patch);
}

/// Put the window back where it was.
///
/// Called before the window is shown, so the user never sees it appear in one place and jump
/// to another.
pub fn restore(window: &WebviewWindow, saved: &WindowState) {
    let width = saved.width.max(MIN_WINDOW_WIDTH);
    let height = saved.height.max(MIN_WINDOW_HEIGHT);

    // Only apply a position that still lands on a monitor. A saved position is a guess about
    // hardware that may have changed since; the size is not.
    if let (Some(x), Some(y)) = (saved.x, saved.y) {
        if is_on_some_monitor(window, x, y, width, height) {
            let _ = window.set_position(PhysicalPosition::new(x, y));
        }
    }
    let _ = window.set_size(PhysicalSize::new(width, height));

    if saved.maximized {
        let _ = window.maximize();
    }

    // Seed the remembered value, so a maximized launch does not forget the smaller size the
    // window had before it was maximized.
    store(WindowState {
        width,
        height,
        x: saved.x,
        y: saved.y,
        maximized: saved.maximized,
    });
}

/// Whether a rectangle overlaps any connected monitor.
///
/// Overlap rather than containment: a window taller than the screen still belongs on that
/// screen, and requiring full containment would reject a perfectly usable position.
fn is_on_some_monitor(window: &WebviewWindow, x: i32, y: i32, width: u32, height: u32) -> bool {
    let Ok(monitors) = window.available_monitors() else {
        // Without monitor information, trusting the saved value is better than refusing to
        // restore anything.
        return true;
    };
    if monitors.is_empty() {
        return true;
    }
    monitors.iter().any(|m| {
        let pos = m.position();
        let size = m.size();
        overlaps(
            x,
            y,
            width,
            height,
            pos.x,
            pos.y,
            size.width as i32,
            size.height as i32,
        )
    })
}

/// Whether a window rectangle shares enough area with a monitor to be usable.
///
/// A pure function so it can be tested: the monitor list cannot be faked here, but the
/// arithmetic that decides whether a saved position is reachable can.
pub fn overlaps(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    left: i32,
    top: i32,
    screen_width: i32,
    screen_height: i32,
) -> bool {
    if width == 0 || height == 0 {
        return false;
    }
    let right = left + screen_width;
    let bottom = top + screen_height;
    // A window counts as reachable when its title bar area is on the monitor: that is what
    // the user sees, and what they need in order to drag it back.
    x + 80 > left && x < right && y + 40 > top && y < bottom
}
