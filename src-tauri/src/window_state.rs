use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{PhysicalPosition, PhysicalSize, Position, Size, Window};

use crate::logging;

const WINDOW_STATE_FILENAME: &str = "window-state.json";
const MIN_LOGICAL_WIDTH: f64 = 1280.0;
const MIN_LOGICAL_HEIGHT: f64 = 720.0;
const MIN_VISIBLE_OVERLAP_PX: i32 = 80;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedWindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WorkRect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    scale_factor: u32, // scale_factor * 1000
}

pub(crate) struct WindowStateTracker {
    file_path: PathBuf,
    state: Mutex<Option<SavedWindowState>>,
}

impl WindowStateTracker {
    pub(crate) fn prepare(data_root: &Path) -> Self {
        let file_path = data_root.join(WINDOW_STATE_FILENAME);
        let saved = load_saved_state(&file_path);
        Self {
            file_path,
            state: Mutex::new(saved),
        }
    }

    pub(crate) fn apply_and_show(&self, window: &Window) {
        let saved = self.state.lock().ok().and_then(|guard| *guard);
        let mut initial = saved;

        if let Some(saved_state) = saved {
            let monitors = collect_work_rects(window);
            if let Some(resolved) = resolve_restorable_state(saved_state, &monitors) {
                let _ = window.set_size(Size::Physical(PhysicalSize::new(
                    resolved.width,
                    resolved.height,
                )));
                if let Some((x, y)) = resolved.position {
                    let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
                } else {
                    let _ = window.center();
                }
                if resolved.maximized {
                    let _ = window.maximize();
                }
                initial = Some(SavedWindowState {
                    x: resolved.position.map_or(saved_state.x, |(x, _)| x),
                    y: resolved.position.map_or(saved_state.y, |(_, y)| y),
                    width: resolved.width,
                    height: resolved.height,
                    maximized: resolved.maximized,
                });
            }
        }

        if let Err(error) = window.show() {
            logging::log_warn(
                "window-state",
                format!("Failed to show main window after restore: {error}"),
            );
        }

        if initial.is_none() {
            initial = capture_current_state(window, None);
        }

        if let Ok(mut guard) = self.state.lock() {
            *guard = initial;
        }
    }

    pub(crate) fn record_geometry(&self, window: &Window) {
        let Ok(mut guard) = self.state.lock() else {
            return;
        };
        if let Some(next) = capture_current_state(window, *guard) {
            *guard = Some(next);
        }
    }

    pub(crate) fn save_on_close(&self, window: &Window) {
        self.record_geometry(window);
        let snapshot = self.state.lock().ok().and_then(|guard| *guard);
        let Some(state) = snapshot else {
            return;
        };
        if let Err(error) = write_saved_state(&self.file_path, &state) {
            logging::log_warn(
                "window-state",
                format!("Failed to persist window state: {error}"),
            );
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RestorableGeometry {
    position: Option<(i32, i32)>,
    width: u32,
    height: u32,
    maximized: bool,
}

fn collect_work_rects(window: &Window) -> Vec<WorkRect> {
    window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|monitor| {
            let area = monitor.work_area();
            WorkRect {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width as i32,
                height: area.size.height as i32,
                scale_factor: (monitor.scale_factor() * 1000.0).round() as u32,
            }
        })
        .collect()
}

fn resolve_restorable_state(
    saved: SavedWindowState,
    monitors: &[WorkRect],
) -> Option<RestorableGeometry> {
    if saved.width == 0 || saved.height == 0 {
        return None;
    }

    let matching_monitor = monitors.iter().copied().find(|monitor| {
        let win_right = saved.x.saturating_add(saved.width as i32);
        let win_bottom = saved.y.saturating_add(saved.height as i32);
        let mon_right = monitor.x.saturating_add(monitor.width);
        let mon_bottom = monitor.y.saturating_add(monitor.height);

        let overlap_w = win_right.min(mon_right) - saved.x.max(monitor.x);
        let overlap_h = win_bottom.min(mon_bottom) - saved.y.max(monitor.y);
        let titlebar_visible = saved.y >= monitor.y - 16 && saved.y <= mon_bottom - 40;
        overlap_w >= MIN_VISIBLE_OVERLAP_PX
            && overlap_h >= MIN_VISIBLE_OVERLAP_PX
            && titlebar_visible
    });

    let reference_monitor = matching_monitor.or_else(|| monitors.first().copied());
    let (min_w, min_h, max_w, max_h) = match reference_monitor {
        Some(monitor) => {
            let scale = (monitor.scale_factor as f64 / 1000.0).max(1.0);
            let min_w = (MIN_LOGICAL_WIDTH * scale).round() as u32;
            let min_h = (MIN_LOGICAL_HEIGHT * scale).round() as u32;
            let max_w = (monitor.width.max(1) as u32).max(min_w);
            let max_h = (monitor.height.max(1) as u32).max(min_h);
            (min_w, min_h, max_w, max_h)
        }
        None => (
            MIN_LOGICAL_WIDTH as u32,
            MIN_LOGICAL_HEIGHT as u32,
            u32::MAX,
            u32::MAX,
        ),
    };

    let width = saved.width.clamp(min_w, max_w);
    let height = saved.height.clamp(min_h, max_h);
    let position = matching_monitor.map(|_| (saved.x, saved.y));

    Some(RestorableGeometry {
        position,
        width,
        height,
        maximized: saved.maximized,
    })
}

fn capture_current_state(
    window: &Window,
    previous: Option<SavedWindowState>,
) -> Option<SavedWindowState> {
    if window.is_minimized().unwrap_or(false) {
        return previous;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        return previous.map(|prev| SavedWindowState {
            maximized: true,
            ..prev
        });
    }
    let pos = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    if size.width == 0 || size.height == 0 {
        return previous;
    }
    Some(SavedWindowState {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized: false,
    })
}

fn load_saved_state(path: &Path) -> Option<SavedWindowState> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            logging::log_warn(
                "window-state",
                format!("Failed to read window state {}: {error}", path.display()),
            );
            return None;
        }
    };
    match serde_json::from_slice::<SavedWindowState>(&bytes) {
        Ok(state) => Some(state),
        Err(error) => {
            logging::log_warn(
                "window-state",
                format!("Ignoring corrupt window state {}: {error}", path.display()),
            );
            None
        }
    }
}

fn write_saved_state(path: &Path, state: &SavedWindowState) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_vec_pretty(state)
        .map_err(|error| std::io::Error::other(error.to_string()))?;
    let temp_path = path.with_extension(format!("json.tmp-{}", std::process::id()));
    {
        let mut file = File::create(&temp_path)?;
        file.write_all(&json)?;
        file.write_all(b"\n")?;
        file.flush()?;
    }
    if let Err(error) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_visible_window_and_clamps_to_minimum() {
        let monitors = [WorkRect {
            x: 0,
            y: 0,
            width: 2560,
            height: 1400,
            scale_factor: 1000,
        }];
        let saved = SavedWindowState {
            x: 120,
            y: 80,
            width: 800,
            height: 600,
            maximized: false,
        };
        let resolved = resolve_restorable_state(saved, &monitors).unwrap();
        assert_eq!(resolved.position, Some((120, 80)));
        assert_eq!(resolved.width, 1280);
        assert_eq!(resolved.height, 720);
        assert!(!resolved.maximized);
    }

    #[test]
    fn drops_offscreen_position_when_monitor_disconnected() {
        let monitors = [WorkRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
            scale_factor: 1000,
        }];
        let saved = SavedWindowState {
            x: 2400,
            y: 120,
            width: 1600,
            height: 900,
            maximized: true,
        };
        let resolved = resolve_restorable_state(saved, &monitors).unwrap();
        assert_eq!(resolved.position, None);
        assert_eq!(resolved.width, 1600);
        assert_eq!(resolved.height, 900);
        assert!(resolved.maximized);
    }
}
