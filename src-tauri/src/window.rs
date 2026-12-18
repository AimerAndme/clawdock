//! Window placement: macOS fullscreen-auxiliary behaviour, HUD quad-space
//! anti-overflow positioning (TECHNICAL_DESIGN.md §6.3), and pet-coordinate
//! persistence in `~/.pet-agent/ui-state.json` (kept out of `config.toml` so
//! user comments there are never rewritten).

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};

pub const PET: &str = "pet";
pub const HUD: &str = "hud";
/// Drag-aura padding in logical px.
pub const DRAG_AURA_PAD: f64 = 24.0;
/// Base pet stage size (tauri.conf.json), the anchor for size tiers.
pub const PET_BASE_W: f64 = 260.0;
pub const PET_BASE_H: f64 = 240.0;
/// Allowed pet size tier range (0.8x small · 1.0x medium · 1.25x large).
pub const PET_SCALE_MIN: f64 = 0.5;
pub const PET_SCALE_MAX: f64 = 1.6;

/// Sanitise a persisted / requested scale factor.
pub fn clamp_pet_scale(scale: f64) -> f64 {
    if !scale.is_finite() || scale <= 0.0 {
        1.0
    } else {
        scale.clamp(PET_SCALE_MIN, PET_SCALE_MAX)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default)]
pub struct WorkArea {
    /// Logical px, desktop-relative top-left origin.
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub scale: f64,
}

/* ------------------------------------------------------------------ */
/* ui-state.json                                                       */
/* ------------------------------------------------------------------ */

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UiState {
    pub pet_x: Option<f64>,
    pub pet_y: Option<f64>,
    /// "{w}x{h}@{x},{y}" of the monitor the pet rested on.
    pub pet_monitor: Option<String>,
    /// Last active pet id (kept out of config.toml for the same reason).
    pub active_pet: Option<String>,
    /// Pet size tier (1.0 = 260×240 base rig), restored on startup.
    #[serde(default)]
    pub pet_scale: Option<f64>,
}

impl UiState {
    fn path() -> std::path::PathBuf {
        crate::config::dirs().root.join("ui-state.json")
    }

    pub fn load() -> Self {
        std::fs::read_to_string(Self::path())
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    }

    pub fn save(&self) {
        if let Ok(raw) = serde_json::to_string_pretty(self) {
            let _ = std::fs::write(Self::path(), raw);
        }
    }
}

/* ------------------------------------------------------------------ */
/* macOS native window dressing                                        */
/* ------------------------------------------------------------------ */

const NS_WINDOW_COLLECTION_CAN_JOIN_ALL_SPACES: u64 = 1 << 0;
const NS_WINDOW_COLLECTION_STATIONARY: u64 = 1 << 4;
const NS_WINDOW_COLLECTION_FULL_SCREEN_AUXILIARY: u64 = 1 << 8;

/// Apply macOS behaviours that plain Tauri config can't express:
/// `CanJoinAllSpaces | Stationary | FullScreenAuxiliary` so both windows float
/// over fullscreen IDEs without stealing the space.
#[cfg(target_os = "macos")]
pub fn apply_macos_behaviour(win: &WebviewWindow) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject as Object;

    let Ok(ptr) = win.ns_window() else { return };
    if ptr.is_null() {
        return;
    }
    unsafe {
        let ns_win: &Object = &*(ptr as *const Object);
        let mask = NS_WINDOW_COLLECTION_CAN_JOIN_ALL_SPACES
            | NS_WINDOW_COLLECTION_STATIONARY
            | NS_WINDOW_COLLECTION_FULL_SCREEN_AUXILIARY;
        let _: () = msg_send![ns_win, setCollectionBehavior: mask];
        if win.label() == PET {
            // The pet must never become the key window (no Dock bounce).
            let _: () = msg_send![ns_win, setCanHide: false];
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn apply_macos_behaviour(_win: &WebviewWindow) {}

/// Show a window without activating the whole app (macOS).
#[cfg(target_os = "macos")]
pub fn show_without_activation(win: &WebviewWindow) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject as Object;

    let _ = win.show();
    let Ok(ptr) = win.ns_window() else { return };
    if ptr.is_null() {
        return;
    }
    unsafe {
        let ns_win: &Object = &*(ptr as *const Object);
        let _: () = msg_send![ns_win, orderFrontRegardless];
    }
}

#[cfg(not(target_os = "macos"))]
pub fn show_without_activation(win: &WebviewWindow) {
    let _ = win.show();
}

/* ------------------------------------------------------------------ */
/* Work area                                                           */
/* ------------------------------------------------------------------ */

/// macOS: query NSScreen.visibleFrame for the screen containing `point`
/// (logical desktop coords, top-left origin after conversion).
#[cfg(target_os = "macos")]
fn work_area_on_main(pt_logical: (f64, f64)) -> Option<WorkArea> {
    use objc2::rc::Retained;
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSScreen;
    use objc2_foundation::NSArray;

    let mtm = MainThreadMarker::new()?;
    {
        let screens: Retained<NSArray<NSScreen>> = NSScreen::screens(mtm);
        // Primary screen (origin 0,0 bottom-left) anchors the Y conversion.
        let primary_h: f64 = screens
            .iter()
            .find(|s| s.frame().origin.y == 0.0 && s.frame().origin.x == 0.0)
            .map(|s| s.frame().size.height)
            .unwrap_or(900.0);

        let mut fallback: Option<WorkArea> = None;
        for screen in screens.iter() {
            let frame = screen.frame();
            let visible = screen.visibleFrame();
            let scale = screen.backingScaleFactor() as f64;
            // bottom-left origin -> top-left origin
            let top_left_y = primary_h - (frame.origin.y + frame.size.height);
            let wa_x = frame.origin.x + visible.origin.x;
            let wa_y = primary_h - (frame.origin.y + visible.origin.y + visible.size.height);
            let area = WorkArea {
                x: wa_x,
                y: wa_y,
                w: visible.size.width,
                h: visible.size.height,
                scale: if scale > 0.0 { scale } else { 1.0 },
            };
            let contains = pt_logical.0 >= frame.origin.x
                && pt_logical.0 <= frame.origin.x + frame.size.width
                && pt_logical.1 >= top_left_y
                && pt_logical.1 <= top_left_y + frame.size.height;
            if contains {
                return Some(area);
            }
            if fallback.is_none() {
                fallback = Some(area);
            }
        }
        fallback
    }
}

/// Windows: MonitorFromPoint + GetMonitorInfoW (rcWork, already top-left).
#[cfg(windows)]
fn work_area_on_main(pt_physical: (i32, i32)) -> Option<WorkArea> {
    use windows_sys::Win32::Foundation::{POINT, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };

    unsafe {
        let point = POINT { x: pt_physical.0, y: pt_physical.1 };
        let monitor = MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST);
        if monitor == 0 {
            return None;
        }
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(monitor, &mut info as *mut _ as *mut _) == 0 {
            return None;
        }
        let wa: RECT = info.rcWork;
        // physical px, top-left origin; caller converts to logical
        Some(WorkArea {
            x: wa.left as f64,
            y: wa.top as f64,
            w: (wa.right - wa.left) as f64,
            h: (wa.bottom - wa.top) as f64,
            scale: 1.0,
        })
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn work_area_on_main(_pt: (f64, f64)) -> Option<WorkArea> {
    None
}

/// Work area (logical px, top-left origin) of the monitor the pet lives on.
pub fn work_area_for_pet(app: &AppHandle) -> Result<WorkArea, String> {
    let pet = app
        .get_webview_window(PET)
        .ok_or_else(|| "pet window missing".to_string())?;
    let pos = pet
        .outer_position()
        .map_err(|e| format!("pet position: {e}"))?;
    let scale = pet.scale_factor().unwrap_or(1.0);
    let size = pet.outer_size().unwrap_or_default();
    let center_phys = (
        pos.x as f64 + size.width as f64 / 2.0,
        pos.y as f64 + size.height as f64 / 2.0,
    );

    #[cfg(target_os = "macos")]
    {
        let center_logical = (center_phys.0 / scale, center_phys.1 / scale);
        match run_on_main_sync(app, move || work_area_on_main(center_logical)).flatten() {
            Some(mut wa) => {
                wa.scale = scale;
                return Ok(wa);
            }
            None => return fallback_work_area(&pet, scale),
        }
    }
    #[cfg(windows)]
    {
        let Some(mut wa) = run_on_main_sync(
            app,
            move || work_area_on_main((center_phys.0 as i32, center_phys.1 as i32)),
        )
        .flatten()
        else {
            return fallback_work_area(&pet, scale);
        };
        wa.scale = scale;
        // windows work area came back in physical px; convert to logical
        wa.x /= scale;
        wa.y /= scale;
        wa.w /= scale;
        wa.h /= scale;
        return Ok(wa);
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        return fallback_work_area(&pet, scale);
    }
}

fn fallback_work_area(pet: &WebviewWindow, scale: f64) -> Result<WorkArea, String> {
    let monitor = pet
        .current_monitor()
        .ok()
        .flatten()
        .ok_or_else(|| "no monitor".to_string())?;
    let pos = monitor.position();
    let size = monitor.size();
    // crude: reserve 28px for menu/taskbar
    Ok(WorkArea {
        x: pos.x as f64 / scale,
        y: pos.y as f64 / scale + 28.0,
        w: size.width as f64 / scale,
        h: (size.height as f64 - 28.0) / scale,
        scale,
    })
}

/// Run a closure on the main thread and wait for its result.
pub fn run_on_main_sync<R, F>(app: &AppHandle, f: F) -> Option<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::channel();
    let ok = app.run_on_main_thread(move || {
        let _ = tx.send(f());
    });
    ok.ok()?;
    rx.recv().ok()
}

/* ------------------------------------------------------------------ */
/* HUD quad-space positioning                                          */
/* ------------------------------------------------------------------ */

/// Place the HUD anchored to the pet with four-quadrant flip, clamped into
/// the current monitor's work area. All math in logical px.
pub fn position_hud_near_pet(app: &AppHandle) -> Result<(), String> {
    let pet = app
        .get_webview_window(PET)
        .ok_or_else(|| "pet window missing".to_string())?;
    let hud = app
        .get_webview_window(HUD)
        .ok_or_else(|| "hud window missing".to_string())?;

    let pet_pos = pet
        .outer_position()
        .map_err(|e| format!("pet position: {e}"))?;
    let pet_size = pet.outer_size().map_err(|e| format!("pet size: {e}"))?;
    let scale = pet.scale_factor().unwrap_or(1.0);
    let wa = work_area_for_pet(app)?;

    let pet_l = (pet_pos.x as f64 / scale, pet_pos.y as f64 / scale);
    let pet_w = pet_size.width as f64 / scale;
    let pet_h = pet_size.height as f64 / scale;

    let hud_size = hud.inner_size().map_err(|e| format!("hud size: {e}"))?;
    let mut hud_w = hud_size.width as f64 / scale;
    let mut hud_h = hud_size.height as f64 / scale;
    // HUD may be hidden (size 0) — use the configured default.
    if hud_w < 200.0 {
        hud_w = 440.0;
    }
    if hud_h < 150.0 {
        hud_h = 520.0;
    }

    let margin = 14.0;

    // horizontal: prefer right of pet, flip left when it would overflow
    let mut x = pet_l.0 + pet_w + margin;
    if x + hud_w > wa.x + wa.w {
        x = pet_l.0 - hud_w - margin;
    }
    if x < wa.x {
        // clamp: keep on-screen, overlapping the pet is the last resort
        x = (wa.x + wa.w - hud_w).max(wa.x);
    }

    // vertical: prefer above the pet, drop below when it would overflow
    let mut y = pet_l.1 - hud_h - margin;
    if y < wa.y {
        y = pet_l.1 + pet_h + margin;
    }
    if y + hud_h > wa.y + wa.h {
        y = (wa.y + wa.h - hud_h).max(wa.y);
    }

    hud
        .set_position(PhysicalPosition::new(
            (x * scale).round() as i32,
            (y * scale).round() as i32,
        ))
        .map_err(|e| format!("hud position: {e}"))
}

/// Restore the pet to its remembered position, clamped into the primary
/// work area of the monitor it used to live on (multi-monitor memory).
pub fn restore_pet_position(app: &AppHandle) {
    let Some(pet) = app.get_webview_window(PET) else { return };
    let state = UiState::load();
    let (Some(x), Some(y)) = (state.pet_x, state.pet_y) else { return };
    let scale = pet.scale_factor().unwrap_or(1.0);
    let size = pet.outer_size().unwrap_or_default();
    let w = size.width as f64 / scale;
    let h = size.height as f64 / scale;
    if let Ok(wa) = work_area_for_pet(app) {
        let cx = (x + w / 2.0).clamp(wa.x, wa.x + wa.w);
        let cy = (y + h / 2.0).clamp(wa.y, wa.y + wa.h);
        let px = ((cx - w / 2.0) * scale).round() as i32;
        let py = ((cy - h / 2.0) * scale).round() as i32;
        let _ = pet.set_position(PhysicalPosition::new(px, py));
    } else {
        let _ = pet.set_position(PhysicalPosition::new(
            (x * scale).round() as i32,
            (y * scale).round() as i32,
        ));
    }
}

/// Persist the pet position (logical, desktop-relative).
pub fn remember_pet_position(app: &AppHandle) {
    let Some(pet) = app.get_webview_window(PET) else { return };
    let Ok(pos) = pet.outer_position() else { return };
    let scale = pet.scale_factor().unwrap_or(1.0);
    let mut state = UiState::load();
    state.pet_x = Some(pos.x as f64 / scale);
    state.pet_y = Some(pos.y as f64 / scale);
    if let Ok(Some(monitor)) = pet.current_monitor() {
        let mpos = monitor.position();
        let msize = monitor.size();
        state.pet_monitor = Some(format!(
            "{}x{}@{},{}",
            msize.width, msize.height, mpos.x, mpos.y
        ));
    }
    state.save();
}

/* ------------------------------------------------------------------ */
/* Pet size tiers                                                      */
/* ------------------------------------------------------------------ */

/// Resize the pet stage to `scale × base`, keeping the visual centre
/// anchored so the pet grows around itself instead of toward bottom-right.
pub fn resize_pet_centered(pet: &WebviewWindow, scale: f64) {
    let scale = clamp_pet_scale(scale);
    let w = PET_BASE_W * scale;
    let h = PET_BASE_H * scale;
    let dpi = pet.scale_factor().unwrap_or(1.0);
    let old = pet.outer_size().ok();
    let pos = pet.outer_position().ok();
    let _ = pet.set_size(tauri::LogicalSize::new(w, h));
    if let (Some(old), Some(pos)) = (old, pos) {
        let dw = w - old.width as f64 / dpi;
        let dh = h - old.height as f64 / dpi;
        let _ = pet.set_position(PhysicalPosition::new(
            (pos.x as f64 - dw * dpi / 2.0).round() as i32,
            (pos.y as f64 - dh * dpi / 2.0).round() as i32,
        ));
    }
}

/// Apply the remembered size tier (if any) — call before
/// [`restore_pet_position`] so the position clamp sees the final size.
pub fn apply_pet_scale(app: &AppHandle) {
    let Some(pet) = app.get_webview_window(PET) else { return };
    let scale = UiState::load()
        .pet_scale
        .map(clamp_pet_scale)
        .unwrap_or(1.0);
    if (scale - 1.0).abs() > f64::EPSILON {
        resize_pet_centered(&pet, scale);
    }
}

#[cfg(test)]
mod tests {
    use super::clamp_pet_scale;

    #[test]
    fn scale_is_clamped_to_supported_tiers() {
        assert!((clamp_pet_scale(0.8) - 0.8).abs() < f64::EPSILON);
        assert!((clamp_pet_scale(1.0) - 1.0).abs() < f64::EPSILON);
        assert!((clamp_pet_scale(1.25) - 1.25).abs() < f64::EPSILON);
        // out-of-range / garbage values fall back inside the tier window
        assert!((clamp_pet_scale(0.1) - super::PET_SCALE_MIN).abs() < f64::EPSILON);
        assert!((clamp_pet_scale(9.0) - super::PET_SCALE_MAX).abs() < f64::EPSILON);
        assert!((clamp_pet_scale(f64::NAN) - 1.0).abs() < f64::EPSILON);
        assert!((clamp_pet_scale(0.0) - 1.0).abs() < f64::EPSILON);
    }
}
