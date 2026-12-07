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

use tauri::{AppHandle, LogicalPosition, LogicalSize, WebviewWindow};

use crate::types::{WindowState, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH};

/// How long the window has to sit still before its geometry is written.
///
/// Dragging a window produces a Resized and a Moved per frame; without this the settings file
/// would be rewritten hundreds of times a second.
const WRITE_DELAY: Duration = Duration::from_millis(400);

/// Set while a write is scheduled, so a burst of events schedules one write, not hundreds.
static PENDING: AtomicBool = AtomicBool::new(false);

/// Set while the window's size is not the one the user chose.
///
/// Entering fullscreen resizes the window to the screen, and the Resized event that
/// reports it can arrive BEFORE `is_fullscreen()` starts answering true. The old guard
/// therefore let the fullscreen size through, it was written to settings, and the next
/// launch opened at screen size — the "fullscreen, quit, reopen, huge window" report.
///
/// This flag is set synchronously by the code that asks for the change, so it covers the
/// whole window in which the event and the state disagree, not just the state itself.
static SUSPENDED: AtomicBool = AtomicBool::new(false);

/// Stop recording geometry until [`resume`] is called.
///
/// Called around a fullscreen transition and while the app is closing, where any size the
/// window reports is transient rather than chosen.
pub fn suspend() {
    SUSPENDED.store(true, Ordering::SeqCst);
}

/// Resume recording geometry, after the window has settled on a real size.
pub fn resume() {
    SUSPENDED.store(false, Ordering::SeqCst);
}

/// Whether geometry recording is currently suspended.
pub fn is_suspended() -> bool {
    SUSPENDED.load(Ordering::SeqCst)
}

/// The last geometry worth saving. Held here so the delayed write does not have to ask the
/// window again — by then it may have moved on, or be gone.
static LAST: Mutex<Option<WindowState>> = Mutex::new(None);

/// Record the window's current geometry, unless it is in a state that must not be saved.
///
/// Returns early while fullscreen or minimised: those are not the geometry the user chose.
pub fn remember(window: &WebviewWindow) {
    if is_suspended() {
        return;
    }
    if window.is_fullscreen().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return;
    }

    // A maximized window reports the size it fills, not the size it will return to. Storing
    // that size would make "unmaximize after restart" impossible — the window would come back
    // full-screen-sized with no memory of the smaller box.
    let maximized = window.is_maximized().unwrap_or(false);

    // Both branches below end up with LOGICAL pixels, which is the unit tauri.conf.json
    // declares and the unit this field has always meant. Storing physical instead was the
    // startup jump: a window the user sized to 1100 logical was written down as 1650 on a
    // 150% display, and the next launch opened it at 1650 logical — 2475 physical — before
    // snapping back.
    //
    // The factor comes from the window rather than a monitor, so a window straddling two
    // displays is converted by the rule the window itself is using.
    let scale = window.scale_factor().unwrap_or(1.0);
    if !scale.is_finite() || scale <= 0.0 {
        return;
    }

    let (width, height, x, y) = if maximized {
        // LAST already holds logical values, so it is used as it stands. Converting it again
        // would divide by the scale a second time and shrink the remembered size on every
        // maximize.
        let previous = LAST.lock().ok().and_then(|slot| slot.clone());
        match previous {
            // A maximize event arrives more than once — a focus change re-sends one — so
            // the previous value is kept whether or not it was already marked maximized.
            // The old check required `!prev.maximized` and fell through to the default on
            // the second event, which replaced the user's real window size with 1100x720.
            Some(prev) => (prev.width, prev.height, prev.x, prev.y),
            None => {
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
        let size = match window.inner_size() {
            Ok(size) => size,
            Err(_) => return,
        };
        let logical = size.to_logical::<f64>(scale);
        if !logical.width.is_finite() || !logical.height.is_finite() {
            return;
        }
        // The position is converted to the same frame as the size. A physical position
        // paired with a logical size would place the window at the wrong spot on any
        // display whose scale is not 100%.
        let logical_pos = window.outer_position().ok().and_then(|p| {
            let converted = p.to_logical::<f64>(scale);
            if converted.x.is_finite() && converted.y.is_finite() {
                Some((converted.x.round() as i32, converted.y.round() as i32))
            } else {
                None
            }
        });
        (
            logical.width.round().max(0.0) as u32,
            logical.height.round().max(0.0) as u32,
            logical_pos.map(|(px, _)| px),
            logical_pos.map(|(_, py)| py),
        )
    };

    if width < MIN_WINDOW_WIDTH || height < MIN_WINDOW_HEIGHT {
        return;
    }

    store(WindowState {
        width,
        height,
        x,
        y,
        maximized,
    });
}

/// Record the window's geometry as the size to come back to.
///
/// Called immediately before a fullscreen transition, while the window is still in the
/// state the user chose. Without it there is a window in which the transition has started
/// and the old size is already unrecoverable.
pub fn capture_normal(window: &WebviewWindow) {
    let was_suspended = is_suspended();
    resume();
    remember(window);
    if was_suspended {
        suspend();
    }
}

/// Fit a saved size and position onto the monitor they belong to.
///
/// A settings file written by an older build — or by the fullscreen bug — can hold a window
/// the size of the screen, or larger. Restoring it verbatim is what makes the app open
/// "huge". The saved *position* is still a guess about hardware, so the size is clamped to
/// the monitor it lands on and the position is pulled back inside it.
fn fit_to_monitor(
    window: &WebviewWindow,
    x: Option<i32>,
    y: Option<i32>,
    width: u32,
    height: u32,
) -> (u32, u32) {
    let Ok(monitors) = window.available_monitors() else {
        return (width, height);
    };
    if monitors.is_empty() {
        return (width, height);
    }
    // The monitor whose logical bounds contain the saved position, or the first one when
    // there is no saved position or it points somewhere that no longer exists.
    let target = monitors
        .iter()
        .find(|m| {
            let scale = m.scale_factor();
            if !scale.is_finite() || scale <= 0.0 {
                return false;
            }
            let pos = m.position().to_logical::<f64>(scale);
            let size = m.size().to_logical::<f64>(scale);
            match (x, y) {
                (Some(x), Some(y)) => {
                    overlaps(
                        x,
                        y,
                        width,
                        height,
                        pos.x.round() as i32,
                        pos.y.round() as i32,
                        size.width.round() as i32,
                        size.height.round() as i32,
                    )
                }
                _ => false,
            }
        })
        .or_else(|| monitors.first());
    let Some(monitor) = target else {
        return (width, height);
    };
    let scale = monitor.scale_factor();
    if !scale.is_finite() || scale <= 0.0 {
        return (width, height);
    }
    let size = monitor.size().to_logical::<f64>(scale);
    // A window may be nearly the whole screen, but equal-to-the-screen is the fullscreen
    // size this app must never come back at; the margin keeps the title bar reachable.
    let max_width = ((size.width - 80.0).round() as i64).max(MIN_WINDOW_WIDTH as i64);
    let max_height = ((size.height - 80.0).round() as i64).max(MIN_WINDOW_HEIGHT as i64);
    let width = (width as i64).min(max_width).max(MIN_WINDOW_WIDTH as i64) as u32;
    let height = (height as i64).min(max_height).max(MIN_WINDOW_HEIGHT as i64) as u32;
    (width, height)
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
    let (width, height) = fit_to_monitor(
        window,
        saved.x,
        saved.y,
        saved.width.max(MIN_WINDOW_WIDTH),
        saved.height.max(MIN_WINDOW_HEIGHT),
    );

    // Logical, matching tauri.conf.json and matching what `remember` writes. Restoring a
    // physical size here was the other half of the startup jump: the config declares 1100
    // logical, then this set 1100 physical, which is 733 logical at 150%. The window appeared
    // at one size and snapped to another.
    //
    // Only apply a position that still lands on a monitor. A saved position is a guess about
    // hardware that may have changed since; the size is not.
    if let (Some(x), Some(y)) = (saved.x, saved.y) {
        if is_on_some_monitor(window, x, y, width, height) {
            let _ = window.set_position(LogicalPosition::new(x, y));
        }
    }
    let _ = window.set_size(LogicalSize::new(width, height));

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

/// Put the window back to the size a fresh install opens at, and remember that.
///
/// The escape hatch for a window that has been left unusable — dragged mostly off screen,
/// or saved at a size the current display cannot show. Refused while fullscreen, because
/// the window is not then showing the size that would be reset.
pub fn reset(window: &WebviewWindow) -> Result<(), String> {
    if window.is_fullscreen().unwrap_or(false) {
        return Err("请先退出全屏再还原窗口大小".into());
    }
    let width = crate::types::DEFAULT_WINDOW_WIDTH;
    let height = crate::types::DEFAULT_WINDOW_HEIGHT;
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }
    window
        .set_size(LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    // Centred rather than put back at the old position: the old position is as likely to be
    // the problem as the size.
    let _ = window.center();
    let (x, y) = window
        .outer_position()
        .ok()
        .map(|p| {
            let scale = window.scale_factor().unwrap_or(1.0);
            let logical = p.to_logical::<f64>(if scale > 0.0 { scale } else { 1.0 });
            (logical.x.round() as i32, logical.y.round() as i32)
        })
        .map_or((None, None), |(x, y)| (Some(x), Some(y)));
    store(WindowState {
        width,
        height,
        x,
        y,
        maximized: false,
    });
    Ok(())
}

/// Whether a rectangle overlaps any connected monitor.
///
/// Overlap rather than containment: a window taller than the screen still belongs on that
/// screen, and requiring full containment would reject a perfectly usable position.
/// The rectangle passed in is in LOGICAL pixels, so each monitor's physical bounds are
/// converted to logical before comparing. Mixing the two would call a perfectly visible
/// position unreachable at any scale other than 100%: a window at logical x=1600 on a 150%
/// display sits at physical 2400, and comparing it against a physical screen width of 2880
/// would pass while the same numbers in the other frame would not.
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
        // Each monitor carries its own scale factor, so a window saved on a 150% display is
        // checked against that display's logical bounds and not its neighbour's.
        let scale = m.scale_factor();
        if !scale.is_finite() || scale <= 0.0 {
            return false;
        }
        let pos = m.position().to_logical::<f64>(scale);
        let size = m.size().to_logical::<f64>(scale);
        overlaps(
            x,
            y,
            width,
            height,
            pos.x.round() as i32,
            pos.y.round() as i32,
            size.width.round() as i32,
            size.height.round() as i32,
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
