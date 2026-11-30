use serde::{Deserialize, Serialize};
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgeMode {
    Hidden,
    Handle,
    Panel,
    Alert,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgeAction {
    Open,
    Toggle,
    Settings,
    Close,
}

#[derive(Default)]
pub struct PendingAction(Mutex<Option<EdgeAction>>);

pub fn request_action(app: &AppHandle, action: EdgeAction) {
    let Some(window) = app.get_webview_window("edge") else {
        return;
    };
    *app.state::<PendingAction>()
        .0
        .lock()
        .expect("edge action lock") = Some(action);
    let _ = window.emit("edge-action", ());
}

#[tauri::command]
pub fn take_edge_action(action: tauri::State<'_, PendingAction>) -> Option<EdgeAction> {
    action.0.lock().expect("edge action lock").take()
}

#[derive(Clone, Copy)]
struct HoverRegion {
    origin: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    mode: EdgeMode,
}

impl HoverRegion {
    fn contains(self, cursor: PhysicalPosition<f64>) -> bool {
        let x = cursor.x - f64::from(self.origin.x);
        let y = cursor.y - f64::from(self.origin.y);
        (0.0..f64::from(self.size.width)).contains(&x)
            && (0.0..f64::from(self.size.height)).contains(&y)
    }
}

#[derive(Default)]
pub struct HoverTracker(Mutex<Option<HoverRegion>>);

#[derive(Clone, PartialEq, Serialize)]
struct HoverEvent {
    mode: EdgeMode,
    inside: bool,
}

pub fn start_hover_tracking(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Some(window) = app.get_webview_window("edge") else {
            return;
        };
        let mut previous = None;
        loop {
            let region = *app
                .state::<HoverTracker>()
                .0
                .lock()
                .expect("edge hover lock");
            let event = region.and_then(|region| {
                app.cursor_position().ok().map(|cursor| HoverEvent {
                    mode: region.mode,
                    inside: region.contains(cursor),
                })
            });
            if event != previous {
                if let Some(event) = &event {
                    let _ = window.emit("edge-hover", event);
                }
                previous = event;
            }
            tokio::time::sleep(Duration::from_millis(if region.is_some() {
                40
            } else {
                120
            }))
            .await;
        }
    });
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HoverSize {
    Small,
    Medium,
    Large,
}

impl HoverSize {
    fn length(self) -> u32 {
        match self {
            Self::Small => 110,
            Self::Medium => 180,
            Self::Large => 260,
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PanelHeight {
    Small,
    Medium,
    Large,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    id: String,
    name: Option<String>,
    width: u32,
    height: u32,
    primary: bool,
}

fn monitor_id(monitor: &Monitor) -> String {
    let position = monitor.position();
    format!("{}:{}:{}", monitor.name().map(String::as_str).unwrap_or_default(), position.x, position.y)
}

#[cfg(windows)]
fn windows_monitor_names() -> std::collections::HashMap<String, String> {
    use windows_sys::Win32::{
        Devices::Display::{
            DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
            DISPLAYCONFIG_DEVICE_INFO_HEADER, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO,
            DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_TARGET_DEVICE_NAME,
            DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QDC_ONLY_ACTIVE_PATHS,
            QueryDisplayConfig,
        },
        Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS},
    };

    fn read_name(buffer: &[u16]) -> String {
        let length = buffer
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(buffer.len());
        String::from_utf16_lossy(&buffer[..length]).trim().to_owned()
    }

    let mut names = std::collections::HashMap::new();
    // Windows can change the required buffer sizes when a monitor is plugged in or removed.
    for _ in 0..3 {
        let (mut path_count, mut mode_count) = (0, 0);
        let flags = QDC_ONLY_ACTIVE_PATHS;
        if unsafe { GetDisplayConfigBufferSizes(flags, &mut path_count, &mut mode_count) }
            != ERROR_SUCCESS
        {
            break;
        }
        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); mode_count as usize];
        let result = unsafe {
            QueryDisplayConfig(
                flags,
                &mut path_count,
                paths.as_mut_ptr(),
                &mut mode_count,
                modes.as_mut_ptr(),
                std::ptr::null_mut(),
            )
        };
        if result == ERROR_INSUFFICIENT_BUFFER {
            continue;
        }
        if result != ERROR_SUCCESS {
            break;
        }

        for path in paths.into_iter().take(path_count as usize) {
            let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME {
                header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                    r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                    size: size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32,
                    adapterId: path.sourceInfo.adapterId,
                    id: path.sourceInfo.id,
                },
                ..Default::default()
            };
            let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME {
                header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                    r#type: DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
                    size: size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32,
                    adapterId: path.targetInfo.adapterId,
                    id: path.targetInfo.id,
                },
                ..Default::default()
            };
            // Both request packets are repr(C) structs that begin with the header.
            if unsafe { DisplayConfigGetDeviceInfo((&raw mut source).cast()) } != 0
                || unsafe { DisplayConfigGetDeviceInfo((&raw mut target).cast()) } != 0
            {
                continue;
            }
            let name = read_name(&target.monitorFriendlyDeviceName);
            if !name.is_empty() {
                names
                    .entry(read_name(&source.viewGdiDeviceName))
                    .or_insert(name);
            }
        }
        break;
    }
    names
}

#[tauri::command]
pub fn list_displays(window: WebviewWindow) -> Result<Vec<DisplayInfo>, String> {
    if window.label() != "edge" {
        return Err("Invalid window".into());
    }
    let monitors = window
        .available_monitors()
        .map_err(|error| error.to_string())?;
    let primary_id = window
        .primary_monitor()
        .map_err(|error| error.to_string())?
        .map(|monitor| monitor_id(&monitor));
    #[cfg(windows)]
    let names = windows_monitor_names();
    let mut displays: Vec<_> = monitors
        .into_iter()
        .map(|monitor| {
            let size = monitor.size();
            let id = monitor_id(&monitor);
            let primary = primary_id.as_deref() == Some(id.as_str());
            #[cfg(windows)]
            let name = monitor.name().and_then(|device| names.get(device)).cloned();
            #[cfg(not(windows))]
            let name = monitor.name().cloned();
            DisplayInfo {
                id,
                name,
                width: size.width,
                height: size.height,
                primary,
            }
        })
        .collect();
    displays.sort_by_key(|display| !display.primary);
    Ok(displays)
}

fn panel_size(
    side: bool,
    height: PanelHeight,
    scale: f64,
    work_size: PhysicalSize<u32>,
) -> PhysicalSize<u32> {
    let (width, height) = match (side, height) {
        (true, PanelHeight::Small) => (336.0, 340.0),
        (true, PanelHeight::Medium) => (336.0, 408.0),
        (true, PanelHeight::Large) => (336.0, 500.0),
        (false, PanelHeight::Small) => (628.0, 248.0),
        (false, PanelHeight::Medium) => (628.0, 300.0),
        (false, PanelHeight::Large) => (628.0, 380.0),
    };
    PhysicalSize::new(
        ((width * scale).round() as u32).min(work_size.width),
        ((height * scale).round() as u32).min(work_size.height),
    )
}

fn trigger_size(
    side: bool,
    hover_size: HoverSize,
    thickness: u32,
    scale: f64,
) -> PhysicalSize<u32> {
    let length = (f64::from(hover_size.length()) * scale).round() as u32;
    let thickness = thickness.clamp(1, 12);
    if side {
        PhysicalSize::new(thickness, length)
    } else {
        PhysicalSize::new(length, thickness)
    }
}

fn side_panel_offset(
    work_height: u32,
    panel_height: u32,
    surface_height: u32,
    position: f64,
) -> i32 {
    let position = if position.is_finite() {
        position.clamp(0.0, 100.0)
    } else {
        50.0
    };
    let travel = work_height.saturating_sub(panel_height);
    let panel_top = (f64::from(travel) * position / 100.0).round() as i32;
    // The hover strip remains centered on the panel it opens.
    panel_top + (panel_height.saturating_sub(surface_height) / 2) as i32
}

#[cfg(windows)]
pub fn suppress_window_border(window: &WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{DWMWA_BORDER_COLOR, DwmSetWindowAttribute};

    let Ok(handle) = window.hwnd() else { return };
    const DWM_COLOR_NONE: u32 = 0xFFFF_FFFE;
    // The CSS owns the shape. Windows 11 can otherwise add a non-client outline.
    unsafe {
        DwmSetWindowAttribute(
            handle.0,
            DWMWA_BORDER_COLOR as u32,
            (&DWM_COLOR_NONE as *const u32).cast(),
            size_of::<u32>() as u32,
        );
    }
}

#[cfg(windows)]
fn set_edge_bounds(
    window: &WebviewWindow,
    origin: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> tauri::Result<()> {
    use windows_sys::Win32::{
        Foundation::RECT,
        UI::WindowsAndMessaging::{
            GetWindowRect, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOOWNERZORDER, SWP_NOSIZE,
            SWP_NOZORDER, SetWindowPos,
        },
    };

    let handle = window.hwnd()?.0;
    let mut bounds = RECT::default();
    let width = size.width as i32;
    let height = size.height as i32;
    let same_size = unsafe { GetWindowRect(handle, &mut bounds) } != 0
        && bounds.right - bounds.left == width
        && bounds.bottom - bounds.top == height;
    if same_size && bounds.left == origin.x && bounds.top == origin.y {
        return Ok(());
    }

    // Keep the live surface for a position-only move, and discard stale pixels when resizing.
    let flags = SWP_NOACTIVATE
        | SWP_NOOWNERZORDER
        | SWP_NOZORDER
        | if same_size {
            SWP_NOSIZE
        } else {
            SWP_NOCOPYBITS
        };
    if unsafe {
        SetWindowPos(
            handle,
            std::ptr::null_mut(),
            origin.x,
            origin.y,
            width,
            height,
            flags,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn set_edge_bounds(
    window: &WebviewWindow,
    origin: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> tauri::Result<()> {
    window.set_size(size)?;
    window.set_position(origin)
}

#[tauri::command]
pub fn edge_layout(
    window: WebviewWindow,
    edge: String,
    mode: EdgeMode,
    hover_size: HoverSize,
    trigger_thickness: u32,
    vertical_position: f64,
    panel_height: PanelHeight,
    display_id: String,
    interactive: bool,
    track_hover: bool,
) -> Result<Option<PhysicalSize<u32>>, String> {
    if window.label() != "edge" {
        return Err("Invalid window".into());
    }
    let layout = || -> tauri::Result<Option<HoverRegion>> {
        if mode == EdgeMode::Hidden {
            window.hide()?;
            return Ok(None);
        }
        let monitors = window.available_monitors()?;
        let primary = window.primary_monitor()?;
        let monitor = monitors.into_iter().find(|monitor| display_id == monitor_id(monitor)).or(primary);
        let Some(monitor) = monitor else {
            return Ok(None);
        };
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let side = edge == "left" || edge == "right";
        let panel = panel_size(side, panel_height, scale, area.size);
        let scaled = |width: f64, height: f64| {
            PhysicalSize::new(
                (width * scale).round() as u32,
                (height * scale).round() as u32,
            )
        };
        let size = match mode {
            EdgeMode::Alert => scaled(400.0, 98.0),
            EdgeMode::Panel => panel,
            _ => trigger_size(side, hover_size, trigger_thickness, scale),
        };
        let size = PhysicalSize::new(
            size.width.min(area.size.width),
            size.height.min(area.size.height),
        );
        let dx = (area.size.width - size.width) as i32;
        let dy = (area.size.height - size.height) as i32;
        let side_y = if side && matches!(mode, EdgeMode::Handle | EdgeMode::Panel) {
            side_panel_offset(
                area.size.height,
                panel.height,
                size.height,
                vertical_position,
            )
        } else {
            dy / 2
        };
        let (x, y) = match edge.as_str() {
            "left" => (0, side_y),
            "right" => (dx, side_y),
            "off" => (dx, dy),
            _ => (dx / 2, 0),
        };
        let origin = PhysicalPosition::new(area.position.x + x, area.position.y + y);
        set_edge_bounds(&window, origin, size)?;
        window.set_focusable(interactive)?;
        if !window.is_visible()? {
            window.show()?;
        }
        if interactive && !window.is_focused()? {
            window.set_focus()?;
        }
        Ok(Some(HoverRegion {
            origin,
            size: window.inner_size()?,
            mode,
        }))
    };
    let tracker = window.state::<HoverTracker>();
    match layout() {
        Ok(region) => {
            *tracker.0.lock().expect("edge hover lock") = region.filter(|region| {
                track_hover && matches!(region.mode, EdgeMode::Handle | EdgeMode::Panel)
            });
            Ok(region.map(|region| region.size))
        }
        Err(error) => {
            *tracker.0.lock().expect("edge hover lock") = None;
            Err(error.to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edge_trigger_keeps_physical_thickness_at_high_dpi() {
        assert_eq!(
            trigger_size(false, HoverSize::Small, 3, 1.5),
            PhysicalSize::new(165, 3)
        );
        assert_eq!(
            trigger_size(true, HoverSize::Large, 3, 1.5),
            PhysicalSize::new(3, 390)
        );
        assert_eq!(
            trigger_size(true, HoverSize::Medium, 20, 1.0),
            PhysicalSize::new(12, 180)
        );
    }

    #[test]
    fn large_hover_region_covers_transparent_space_next_to_the_handle() {
        let cursor = PhysicalPosition::new(-1920.0, 320.0);
        let region = |hover_size: HoverSize| {
            let size = trigger_size(true, hover_size, 3, 1.0);
            HoverRegion {
                origin: PhysicalPosition::new(-1920, 420 - size.height as i32 / 2),
                size,
                mode: EdgeMode::Handle,
            }
        };
        assert!(!region(HoverSize::Small).contains(cursor));
        assert!(region(HoverSize::Large).contains(cursor));
        assert!(!region(HoverSize::Large).contains(PhysicalPosition::new(-1917.0, 320.0)));
    }

    #[test]
    fn side_panel_and_hover_strip_share_the_vertical_anchor() {
        for (position, panel_top) in [(0.0, 0), (50.0, 336), (100.0, 672)] {
            assert_eq!(side_panel_offset(1080, 408, 408, position), panel_top);
            assert_eq!(side_panel_offset(1080, 408, 110, position), panel_top + 149);
        }
        assert_eq!(side_panel_offset(250, 250, 110, 100.0), 70);
        assert_eq!(side_panel_offset(1080, 408, 408, f64::NAN), 336);
    }

    #[test]
    fn panel_height_presets_scale_and_stay_in_the_work_area() {
        let work_size = PhysicalSize::new(1920, 1080);
        for (preset, side_height, top_height) in [
            (PanelHeight::Small, 510, 372),
            (PanelHeight::Medium, 612, 450),
            (PanelHeight::Large, 750, 570),
        ] {
            let side = panel_size(true, preset, 1.5, work_size);
            assert_eq!(side, PhysicalSize::new(504, side_height));
            assert_eq!(
                panel_size(false, preset, 1.5, work_size),
                PhysicalSize::new(942, top_height)
            );
            let panel_top = side_panel_offset(work_size.height, side.height, side.height, 100.0);
            let handle_top = side_panel_offset(work_size.height, side.height, 165, 100.0);
            assert_eq!(panel_top as u32 + side.height, work_size.height);
            assert_eq!(handle_top - panel_top, ((side.height - 165) / 2) as i32);
        }
        let short_screen = PhysicalSize::new(620, 420);
        assert_eq!(
            panel_size(false, PanelHeight::Large, 1.5, short_screen),
            short_screen
        );
        assert_eq!(
            panel_size(true, PanelHeight::Large, 1.5, short_screen).height,
            short_screen.height
        );
    }
}
