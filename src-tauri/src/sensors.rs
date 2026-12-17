//! InputSensorBus (TECHNICAL_DESIGN.md §2.3): the zero-permission
//! `CursorTracker` that drives native click-through + the drag aura.
//!
//! Loop (non-main thread): sample the global cursor at ≤30 fps (auto-downclock
//! to ~2 fps when the cursor rests), hit-test the 64×64 bitmask in-process,
//! flip `set_ignore_cursor_events`, and pre-emptively un-pierce inside the
//! +24px drag aura while the left button is held so OS `FileDrop` always
//! lands. Sleep mode short-circuits to full click-through.
//!
//! Button state uses `CGEventSourceButtonState` on macOS and
//! `GetAsyncKeyState(VK_LBUTTON)` on Windows — both are permissionless.

use crate::bitmask::Bitmask;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "macos")]
mod buttons {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceButtonState(state_id: u32, button: u32) -> bool;
    }
    const HID_SYSTEM_STATE: u32 = 1;

    pub fn left_button_down() -> bool {
        unsafe { CGEventSourceButtonState(HID_SYSTEM_STATE, 0) }
    }
}

#[cfg(windows)]
mod buttons {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    pub fn left_button_down() -> bool {
        unsafe { (GetAsyncKeyState(VK_LBUTTON as i32) & (1 << 15)) != 0 }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod buttons {
    pub fn left_button_down() -> bool {
        false
    }
}

pub struct SensorState {
    /// Shared bitmask updated by the `set_pet_bitmask` command.
    pub mask: Mutex<Bitmask>,
    /// Do-not-disturb: pet is fully click-through and stops tracking.
    pub sleep: AtomicBool,
    /// Whether global cursor eye-tracking is enabled (`config.toml` `general.eye_tracking`).
    pub eye_tracking: AtomicBool,
    /// Last ignore state we applied — only flip on change (IPC hygiene).
    pub last_ignore: Mutex<bool>,
}

impl SensorState {
    pub fn new(eye_tracking: bool) -> Self {
        Self {
            mask: Mutex::new(Bitmask::default()),
            sleep: AtomicBool::new(false),
            eye_tracking: AtomicBool::new(eye_tracking),
            last_ignore: Mutex::new(true),
        }
    }
}

impl Default for SensorState {
    fn default() -> Self {
        Self::new(true)
    }
}

/// Reserved extension trait for optional global keyboard/mouse beat hooks
/// (`cargo build --features input-hook`, AGENTS.md §2).
#[cfg(feature = "input-hook")]
pub trait InputHookSensor: Send + Sync + 'static {
    fn start(&self, app: AppHandle) -> Result<(), String>;
    fn stop(&self);
}

const ACTIVE_INTERVAL: Duration = Duration::from_millis(33); // ~30 fps
const IDLE_INTERVAL: Duration = Duration::from_millis(500); // ~2 fps at rest
const IDLE_AFTER: Duration = Duration::from_millis(1500);

static AURA_ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn spawn(app: AppHandle) {
    std::thread::Builder::new()
        .name("cursor-tracker".into())
        .spawn(move || {
            let mut last_pos: Option<(f64, f64)> = None;
            let mut last_move = Instant::now();
            loop {
                let tick_start = Instant::now();
                if let Some(moved_now) = tick(&app, last_pos) {
                    if moved_now {
                        last_move = Instant::now();
                    }
                    last_pos = Some(moved_now_pos(&app));
                }

                let moving = last_move.elapsed() < IDLE_AFTER;
                let interval = if moving { ACTIVE_INTERVAL } else { IDLE_INTERVAL };
                let work = tick_start.elapsed();
                if work < interval {
                    std::thread::sleep(interval - work);
                }
            }
        })
        .expect("spawn cursor tracker");
}

fn moved_now_pos(app: &AppHandle) -> (f64, f64) {
    app.cursor_position()
        .map(|p| (p.x, p.y))
        .unwrap_or((0.0, 0.0))
}

/// One sensor tick. Returns the raw cursor sample when available.
fn tick(app: &AppHandle, last_pos: Option<(f64, f64)>) -> Option<bool> {
    let cursor = app.cursor_position().ok()?;
    let moved = match last_pos {
        Some(prev) => (prev.0 - cursor.x).abs() > 1.0 || (prev.1 - cursor.y).abs() > 1.0,
        None => true,
    };

    let state = app.try_state::<SensorState>()?;
    let Some(pet) = app.get_webview_window(crate::window::PET) else { return Some(moved) };

    // Sleep mode (免打扰): full click-through, no tracking.
    if state.sleep.load(Ordering::Relaxed) {
        let mut last = state.last_ignore.lock().unwrap();
        if !*last {
            *last = true;
            let _ = pet.set_ignore_cursor_events(true);
        }
        return Some(moved);
    }

    // Hidden window: nothing to hit-test.
    if !pet.is_visible().unwrap_or(false) {
        return Some(moved);
    }

    let Ok(pos) = pet.outer_position() else { return Some(moved) };
    let Ok(size) = pet.outer_size() else { return Some(moved) };
    let scale = pet.scale_factor().unwrap_or(1.0);
    if scale <= 0.0 {
        return Some(moved);
    }

    let lx = (cursor.x - pos.x as f64) / scale;
    let ly = (cursor.y - pos.y as f64) / scale;
    let w = size.width as f64 / scale;
    let h = size.height as f64 / scale;

    let cellx = w / crate::bitmask::SIZE as f64;
    let celly = h / crate::bitmask::SIZE as f64;
    let hit_direct = {
        let mask = state.mask.lock().unwrap();
        (lx >= 0.0 && ly >= 0.0 && lx < w && ly < h)
            && mask.hit(
                (lx / cellx).clamp(0.0, 63.0) as u32,
                (ly / celly).clamp(0.0, 63.0) as u32,
            )
    };
    let aura_hit = {
        let mask = state.mask.lock().unwrap();
        mask.hit_padded(lx, ly, crate::window::DRAG_AURA_PAD, cellx.min(celly))
    };
    let dragging = buttons::left_button_down();

    // Click-through policy:
    //   - opaque pixel → interactive (click / right-click / drag the pet);
    //   - transparent but inside the aura while dragging → interactive
    //     (pre-emptive un-pierce so FileDrop lands on the pet);
    //   - otherwise → click-through to whatever is underneath.
    let interactive = hit_direct || (dragging && aura_hit);
    {
        let mut last = state.last_ignore.lock().unwrap();
        let desired = !interactive;
        if *last != desired {
            *last = desired;
            let _ = pet.set_ignore_cursor_events(desired);
        }
    }

    if dragging && aura_hit && !AURA_ACTIVE.load(Ordering::Relaxed) {
        AURA_ACTIVE.store(true, Ordering::Relaxed);
        let _ = pet.emit("pet://drag-hover", serde_json::json!({ "active": true }));
    } else if (!dragging || !aura_hit) && AURA_ACTIVE.load(Ordering::Relaxed) {
        AURA_ACTIVE.store(false, Ordering::Relaxed);
        let _ = pet.emit("pet://drag-hover", serde_json::json!({ "active": false }));
    }

    if (moved || hit_direct || interactive) && state.eye_tracking.load(Ordering::Relaxed) {
        // Emit global cursor relative to the pet stage whenever the cursor
        // moves anywhere on screen so eye/head tracking follows across the
        // entire desktop while generating 0 IPC traffic when the mouse rests.
        let _ = pet.emit(
            "pet://cursor",
            serde_json::json!({
                "gx": cursor.x / scale,
                "gy": cursor.y / scale,
                "lx": lx, "ly": ly, "w": w, "h": h,
            }),
        );
    }
    Some(moved)
}
