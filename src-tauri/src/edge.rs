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

#[derive(Clone, Copy)]
struct HoverTargets {
    activation: HoverRegion,
    hint_edge: Option<HoverRegion>,
    fullscreen_display: Option<DisplayBounds>,
}

#[derive(Clone, Copy)]
struct DisplayBounds {
    origin: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
}

impl HoverTargets {
    fn sample(self, cursor: PhysicalPosition<f64>) -> HoverEvent {
        let inside = self.activation.contains(cursor);
        let near_edge = self.hint_edge.is_some_and(|edge| inside || edge.contains(cursor));
        HoverEvent {
            mode: self.activation.mode,
            inside,
            near_edge,
            fullscreen_blocked: false,
        }
    }

    fn sample_with_protection(
        self,
        cursor: PhysicalPosition<f64>,
        is_fullscreen: impl FnOnce(DisplayBounds) -> bool,
    ) -> HoverEvent {
        let mut event = self.sample(cursor);
        event.fullscreen_blocked = self.fullscreen_display.is_some_and(is_fullscreen);
        if event.fullscreen_blocked {
            event.inside = false;
            event.near_edge = false;
        }
        event
    }
}

#[derive(Default)]
pub struct HoverTracker(Mutex<Option<HoverTargets>>);

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct HoverEvent {
    mode: EdgeMode,
    inside: bool,
    near_edge: bool,
    fullscreen_blocked: bool,
}

pub fn start_hover_tracking(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Some(window) = app.get_webview_window("edge") else {
            return;
        };
        let mut previous = None;
        let mut ignores_cursor = false;
        loop {
            let targets = *app
                .state::<HoverTracker>()
                .0
                .lock()
                .expect("edge hover lock");
            let event = targets.and_then(|targets| {
                app.cursor_position()
                    .ok()
                    .map(|cursor| targets.sample_with_protection(cursor, foreground_covers_display))
            });
            let blocked = event.as_ref().is_some_and(|event| event.fullscreen_blocked);
            if blocked != ignores_cursor && window.set_ignore_cursor_events(blocked).is_ok() {
                ignores_cursor = blocked;
            }
            if event != previous {
                let _ = window.emit("edge-hover", &event);
                previous = event;
            }
            let interval = match targets.map(|targets| targets.activation.mode) {
                Some(EdgeMode::Handle) => 16,
                Some(_) => 40,
                None => 120,
            };
            tokio::time::sleep(Duration::from_millis(interval)).await;
        }
    });
}

#[cfg(windows)]
fn client_covers_display(
    top_left: PhysicalPosition<i32>,
    bottom_right: PhysicalPosition<i32>,
    display: DisplayBounds,
) -> bool {
    let right = display.origin.x + display.size.width as i32;
    let bottom = display.origin.y + display.size.height as i32;
    top_left.x <= display.origin.x
        && top_left.y <= display.origin.y
        && bottom_right.x >= right
        && bottom_right.y >= bottom
}

#[cfg(windows)]
fn foreground_covers_display(display: DisplayBounds) -> bool {
    use windows_sys::Win32::{
        Foundation::{POINT, RECT},
        Graphics::Gdi::ClientToScreen,
        UI::WindowsAndMessaging::{
            GetClassNameW, GetClientRect, GetDesktopWindow, GetForegroundWindow, GetShellWindow,
            GetWindowLongW, IsZoomed, GWL_STYLE, WS_CAPTION,
        },
    };

    let foreground = unsafe { GetForegroundWindow() };
    if foreground.is_null()
        || foreground == unsafe { GetDesktopWindow() }
        || foreground == unsafe { GetShellWindow() }
    {
        return false;
    }

    let mut class_name = [0; 32];
    let length = unsafe {
        GetClassNameW(foreground, class_name.as_mut_ptr(), class_name.len() as i32)
    } as usize;
    if class_name[..length].iter().copied().eq("WorkerW".encode_utf16()) {
        return false;
    }

    let style = unsafe { GetWindowLongW(foreground, GWL_STYLE) } as u32;
    // Captioned maximized windows can cover an entire display with an auto-hidden taskbar.
    if style & WS_CAPTION == WS_CAPTION && unsafe { IsZoomed(foreground) } != 0 {
        return false;
    }

    let mut client = RECT::default();
    if unsafe { GetClientRect(foreground, &mut client) } == 0 {
        return false;
    }
    let mut top_left = POINT { x: client.left, y: client.top };
    let mut bottom_right = POINT { x: client.right, y: client.bottom };
    if unsafe { ClientToScreen(foreground, &mut top_left) } == 0
        || unsafe { ClientToScreen(foreground, &mut bottom_right) } == 0
    {
        return false;
    }

    client_covers_display(
        PhysicalPosition::new(top_left.x, top_left.y),
        PhysicalPosition::new(bottom_right.x, bottom_right.y),
        display,
    )
}

#[cfg(not(windows))]
fn foreground_covers_display(_display: DisplayBounds) -> bool {
    false
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HoverSize {
    Small,
    Medium,
    Large,
}

impl HoverSize {
    fn length(self, side: bool) -> u32 {
        let extra = match self {
            Self::Small => 0,
            Self::Medium => 70,
            Self::Large => 150,
        };
        let hint_length = if side { 110 } else { 344 };
        hint_length + extra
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
    let length = (f64::from(hover_size.length(side)) * scale).round() as u32;
    let thickness = thickness.clamp(1, 12);
    if side {
        PhysicalSize::new(thickness, length)
    } else {
        PhysicalSize::new(length, thickness)
    }
}

fn handle_surface_size(
    side: bool,
    hover_size: HoverSize,
    thickness: u32,
    scale: f64,
) -> PhysicalSize<u32> {
    let mut size = trigger_size(side, hover_size, thickness, scale);
    // Match the room reserved for the hint animation in edge.css.
    let visual_depth = (11.0 * scale).ceil() as u32;
    let extension = if side { 8.0 } else { 22.0 };
    let extension = (extension * scale).ceil() as u32;
    if side {
        size.width = size.width.max(visual_depth);
        size.height += extension;
    } else {
        size.width += extension;
        size.height = size.height.max(visual_depth);
    }
    size
}

fn handle_hover_region(
    mut region: HoverRegion,
    edge: &str,
    hover_size: HoverSize,
    thickness: u32,
    scale: f64,
) -> HoverRegion {
    let side = matches!(edge, "left" | "right");
    let target = trigger_size(side, hover_size, thickness, scale);
    let width = region.size.width.min(target.width);
    let height = region.size.height.min(target.height);
    let extra_width = region.size.width - width;
    let extra_height = region.size.height - height;
    if side {
        if edge == "right" {
            region.origin.x += extra_width as i32;
        }
        region.origin.y += (extra_height / 2) as i32;
    } else {
        region.origin.x += (extra_width / 2) as i32;
    }
    region.size = PhysicalSize::new(width, height);
    region
}

fn hint_edge_region(
    edge: &str,
    mut origin: PhysicalPosition<i32>,
    mut size: PhysicalSize<u32>,
    scale: f64,
) -> HoverRegion {
    let depth = (12.0 * scale).ceil() as u32;
    match edge {
        "left" | "right" => {
            let width = size.width.min(depth);
            if edge == "right" {
                origin.x += (size.width - width) as i32;
            }
            size.width = width;
        }
        _ => size.height = size.height.min(depth),
    }
    HoverRegion { origin, size, mode: EdgeMode::Handle }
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

fn selected_display(window: &WebviewWindow, display_id: &str) -> tauri::Result<Option<Monitor>> {
    let displays = window.available_monitors()?;
    match displays.into_iter().find(|monitor| display_id == monitor_id(monitor)) {
        Some(display) => Ok(Some(display)),
        None => window.primary_monitor(),
    }
}

#[tauri::command]
pub fn edge_can_open(window: WebviewWindow, display_id: String) -> Result<bool, String> {
    let display = selected_display(&window, &display_id).map_err(|error| error.to_string())?;
    Ok(!display.is_some_and(|display| foreground_covers_display(DisplayBounds {
        origin: *display.position(),
        size: *display.size(),
    })))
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
    location_hint: bool,
    fullscreen_protection: bool,
) -> Result<Option<PhysicalSize<u32>>, String> {
    if window.label() != "edge" {
        return Err("Invalid window".into());
    }
    let layout = || -> tauri::Result<Option<(PhysicalSize<u32>, Option<HoverTargets>)>> {
        if mode == EdgeMode::Hidden {
            window.hide()?;
            return Ok(None);
        }
        let Some(monitor) = selected_display(&window, &display_id)? else {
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
            EdgeMode::Alert => scaled(416.0, 114.0),
            EdgeMode::Panel => panel,
            _ => handle_surface_size(side, hover_size, trigger_thickness, scale),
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
        let fullscreen_display = fullscreen_protection.then(|| DisplayBounds {
            origin: *monitor.position(),
            size: *monitor.size(),
        });
        set_edge_bounds(&window, origin, size)?;
        window.set_focusable(interactive)?;
        if !window.is_visible()? {
            window.show()?;
        }
        if interactive && !window.is_focused()?
            && !fullscreen_display.is_some_and(foreground_covers_display)
        {
            window.set_focus()?;
        }
        let size = window.inner_size()?;
        let region = HoverRegion { origin, size, mode };
        let targets = match mode {
            EdgeMode::Handle if track_hover => Some(HoverTargets {
                activation: handle_hover_region(region, &edge, hover_size, trigger_thickness, scale),
                hint_edge: location_hint.then(|| {
                    hint_edge_region(&edge, *monitor.position(), *monitor.size(), scale)
                }),
                fullscreen_display,
            }),
            EdgeMode::Panel if track_hover || fullscreen_protection => Some(HoverTargets {
                activation: region,
                hint_edge: None,
                fullscreen_display,
            }),
            _ => None,
        };
        Ok(Some((size, targets)))
    };
    let tracker = window.state::<HoverTracker>();
    match layout() {
        Ok(surface) => {
            *tracker.0.lock().expect("edge hover lock") = surface.and_then(|(_, targets)| targets);
            Ok(surface.map(|(size, _)| size))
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
            PhysicalSize::new(516, 3)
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
    fn trigger_size_presets_change_the_length_of_the_hint_surface() {
        for (preset, side_length, top_length) in [
            (HoverSize::Small, 110, 344),
            (HoverSize::Medium, 180, 414),
            (HoverSize::Large, 260, 494),
        ] {
            assert_eq!(
                handle_surface_size(true, preset, 3, 1.0),
                PhysicalSize::new(11, side_length + 8),
            );
            assert_eq!(
                handle_surface_size(false, preset, 3, 1.0),
                PhysicalSize::new(top_length + 22, 11),
            );
        }
    }

    #[test]
    fn hint_surface_depth_does_not_change_physical_hover_thickness() {
        let top = HoverRegion {
            origin: PhysicalPosition::new(30, 10),
            size: handle_surface_size(false, HoverSize::Small, 3, 1.5),
            mode: EdgeMode::Handle,
        };
        assert_eq!(top.size, PhysicalSize::new(549, 17));
        let top_hover = handle_hover_region(top, "top", HoverSize::Small, 3, 1.5);
        assert_eq!(top_hover.size, PhysicalSize::new(516, 3));
        assert!(top_hover.contains(PhysicalPosition::new(50.0, 12.0)));
        assert!(!top_hover.contains(PhysicalPosition::new(50.0, 13.0)));
        assert!(!top_hover.contains(PhysicalPosition::new(45.0, 12.0)));

        let right = HoverRegion {
            origin: PhysicalPosition::new(100, 30),
            size: handle_surface_size(true, HoverSize::Small, 3, 1.5),
            mode: EdgeMode::Handle,
        };
        assert_eq!(right.size, PhysicalSize::new(17, 177));
        let right_hover = handle_hover_region(right, "right", HoverSize::Small, 3, 1.5);
        assert_eq!(right_hover.size, PhysicalSize::new(3, 165));
        assert!(!right_hover.contains(PhysicalPosition::new(113.0, 50.0)));
        assert!(right_hover.contains(PhysicalPosition::new(116.0, 50.0)));
        assert!(!right_hover.contains(PhysicalPosition::new(116.0, 35.0)));
    }

    #[test]
    fn selected_edge_reveals_the_hint_without_expanding_the_activation_strip() {
        let origin = PhysicalPosition::new(-1920, -100);
        let size = PhysicalSize::new(1920, 1080);
        let targets = HoverTargets {
            activation: HoverRegion {
                origin: PhysicalPosition::new(-3, 425),
                size: PhysicalSize::new(3, 110),
                mode: EdgeMode::Handle,
            },
            hint_edge: Some(hint_edge_region("right", origin, size, 1.5)),
            fullscreen_display: None,
        };
        for y in [-100.0, 979.0] {
            let event = targets.sample(PhysicalPosition::new(-18.0, y));
            assert!(event.near_edge);
            assert!(!event.inside);
        }
        let event = targets.sample(PhysicalPosition::new(-1.0, 450.0));
        assert!(event.near_edge && event.inside);
        for x in [-1920.0, -19.0, 0.0] {
            assert!(!targets.sample(PhysicalPosition::new(x, 450.0)).near_edge);
        }
        let without_hint = HoverTargets { hint_edge: None, ..targets };
        let event = without_hint.sample(PhysicalPosition::new(-1.0, 450.0));
        assert!(event.inside && !event.near_edge);

        let top = hint_edge_region("top", origin, size, 1.0);
        assert!(top.contains(PhysicalPosition::new(-1920.0, -89.0)));
        assert!(top.contains(PhysicalPosition::new(-1.0, -100.0)));
        assert!(!top.contains(PhysicalPosition::new(-1.0, -88.0)));
        let left = hint_edge_region("left", origin, size, 1.0);
        assert!(left.contains(PhysicalPosition::new(-1909.0, 979.0)));
        assert!(!left.contains(PhysicalPosition::new(-1908.0, 979.0)));
    }

    #[test]
    fn fullscreen_protection_pauses_the_trigger_and_hint_until_fullscreen_ends() {
        let display = DisplayBounds {
            origin: PhysicalPosition::new(0, 0),
            size: PhysicalSize::new(1920, 1080),
        };
        let targets = HoverTargets {
            activation: HoverRegion {
                origin: PhysicalPosition::new(1917, 485),
                size: PhysicalSize::new(3, 110),
                mode: EdgeMode::Handle,
            },
            hint_edge: Some(hint_edge_region("right", display.origin, display.size, 1.0)),
            fullscreen_display: Some(display),
        };
        for y in [10.0, 490.0] {
            let event = targets.sample_with_protection(PhysicalPosition::new(1918.0, y), |_| true);
            assert!(event.fullscreen_blocked && !event.inside && !event.near_edge);
        }
        let away = targets.sample_with_protection(PhysicalPosition::new(920.0, 490.0), |_| true);
        assert!(away.fullscreen_blocked);
        let pointer = PhysicalPosition::new(1918.0, 490.0);
        let event = targets.sample_with_protection(pointer, |_| false);
        assert!(!event.fullscreen_blocked && event.inside && event.near_edge);
        let unprotected = HoverTargets { fullscreen_display: None, ..targets };
        let event = unprotected.sample_with_protection(pointer, |_| panic!("Protection is off"));
        assert!(event.inside && event.near_edge);
    }

    #[cfg(windows)]
    #[test]
    fn fullscreen_client_must_cover_the_selected_display() {
        let display = DisplayBounds {
            origin: PhysicalPosition::new(-1920, -100),
            size: PhysicalSize::new(1920, 1080),
        };
        assert!(client_covers_display(
            PhysicalPosition::new(-1920, -100), PhysicalPosition::new(0, 980), display,
        ));
        assert!(!client_covers_display(
            PhysicalPosition::new(-1920, -70), PhysicalPosition::new(0, 980), display,
        ));
        assert!(!client_covers_display(
            PhysicalPosition::new(0, 0), PhysicalPosition::new(1920, 1080), display,
        ));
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
