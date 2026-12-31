use crate::{orchestration::PanelEffect, preferences::Data, state::Store};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition,
};
fn build(app: &AppHandle, data: &Data) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    let ru = data.prefs.language == "ru";
    let active = app
        .state::<Store>()
        .os
        .snapshot()
        .ok()
        .and_then(|view| view.active(&data.recent));
    let entries = data.tray_entries(active);
    for (index, (city, label, separate)) in entries.iter().enumerate() {
        if *separate && index > 0 {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        menu.append(&MenuItem::with_id(
            app,
            format!("city:{}", city.id),
            label,
            true,
            None::<&str>,
        )?)?;
    }
    if !entries.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    for (id, label) in [
        ("settings", if ru { "Настройки" } else { "Settings" }),
        ("exit", if ru { "Выход" } else { "Exit" }),
    ] {
        menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?;
    }
    Ok(menu)
}
pub fn update(app: &AppHandle, data: &Data) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("tray"), build(app, data)) {
        let _ = tray.set_menu(Some(menu));
    }
}
pub fn refresh(app: &AppHandle) {
    let store = app.state::<Store>();
    let data = store.data.lock().ok().map(|d| d.clone());
    if let Some(data) = data {
        update(app, &data)
    }
}
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let menu = build(app, &app.state::<Store>().data.lock().unwrap())?;
    TrayIconBuilder::with_id("tray")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Timezone Switch")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == "exit" {
                app.exit(0)
            } else {
                open(app, id, None)
            }
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Right,
                    button_state: MouseButtonState::Down,
                    ..
                }
            ) {
                refresh(tray.app_handle());
            }
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                toggle(tray.app_handle())
            }
        })
        .build(app)?;
    Ok(())
}
pub fn toggle(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || toggle_on_main(&handle));
}
fn toggle_on_main(app: &AppHandle) {
    let store = app.state::<Store>();
    let visible = app
        .get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    let effect = store.panel.lock().unwrap().toggle(&store.pending, visible);
    dispatch(app, effect);
}
#[tauri::command]
pub fn hide(app: AppHandle, token: Option<u32>) {
    if token.is_some() {
        hide_request(&app, token);
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let effect = handle.state::<Store>().panel.lock().unwrap().dismiss();
        dispatch(&handle, effect);
    });
}
fn dispatch(app: &AppHandle, effect: PanelEffect) {
    let Some(w) = app.get_webview_window("main") else {
        return;
    };
    match effect {
        PanelEffect::Hide => {
            let _ = w.hide();
            let _ = w.emit("hidden", ());
        }
        PanelEffect::Open { token, target } => {
            let _ = w.emit("open", OpenRequest { token, target });
        }
        PanelEffect::None => {}
    }
}
pub fn hide_request(app: &AppHandle, token: Option<u32>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let store = handle.state::<Store>();
        let effect = store.panel.lock().unwrap().dismiss_request(token);
        dispatch(&handle, effect);
    });
}
pub fn dismiss_unfocused(app: &AppHandle) {
    let store = app.state::<Store>();
    let token = store.panel.lock().unwrap().request.as_ref().map(|r| r.token);
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Retain the tray click/focus grace, scoped to this presentation only.
        std::thread::sleep(std::time::Duration::from_millis(200));
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            let store = app.state::<Store>();
            if !app.get_webview_window("main").is_some_and(|w| {
                w.is_visible().unwrap_or(false) && !w.is_focused().unwrap_or(true)
            }) {
                return;
            }
            let effect = {
                let mut panel = store.panel.lock().unwrap();
                if panel.request.as_ref().map(|r| r.token) != token
                    || !crate::orchestration::can_open(&store.pending)
                {
                    return;
                }
                panel.dismiss()
            };
            dispatch(&app, effect);
        });
    });
}
#[tauri::command]
pub fn ready(app: AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || ready_on_main(&handle));
}
fn ready_on_main(app: &AppHandle) {
    let store = app.state::<Store>();
    if crate::smoke() {
        let ok = app.tray_by_id("tray").is_some()
            && app
                .get_webview_window("main")
                .is_some_and(|w| !w.is_visible().unwrap_or(true))
            && store.os.snapshot().is_ok_and(|view| {
                view.search("Vilnius", &[], &[], 0)
                    .cities
                    .first()
                    .is_some_and(|r| r.city.id == "gn:593116")
            });
        app.exit(if ok { 0 } else { 2 });
        return;
    }
    let page = store.panel.lock().unwrap().ready();
    if let Some((p, cursor)) = page {
        open_on_main(app, &p, cursor)
    }
}
pub fn open(app: &AppHandle, page: &str, cursor: Option<crate::position::Point>) {
    let handle = app.clone();
    let page = page.to_owned();
    let _ = app.run_on_main_thread(move || open_on_main(&handle, &page, cursor));
}
#[derive(Clone, serde::Serialize)]
struct OpenRequest {
    token: u32,
    target: String,
}
fn open_on_main(app: &AppHandle, page: &str, cursor: Option<crate::position::Point>) {
    let store = app.state::<Store>();
    let effect = store.panel.lock().unwrap().open(&store.pending, page, cursor);
    dispatch(app, effect);
}
#[tauri::command]
pub async fn present(app: AppHandle, token: u32) -> Result<bool, &'static str> {
    let (send, receive) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.send(present_on_main(&handle, token));
    })
    .map_err(|_| "read")?;
    tauri::async_runtime::spawn_blocking(move || receive.recv().unwrap_or(Err("read")))
        .await
        .unwrap_or(Err("read"))
}
fn present_on_main(app: &AppHandle, token: u32) -> Result<bool, &'static str> {
    let store = app.state::<Store>();
    let cursor = {
        let panel = store.panel.lock().map_err(|_| "read")?;
        let Some(request) = panel.request.as_ref().filter(|r| r.token == token) else {
            return Ok(false);
        };
        if request.presented {
            return Ok(true);
        }
        request.cursor
    };
    let w = app.get_webview_window("main").ok_or("read")?;
    let anchor = cursor.or_else(|| {
        app.tray_by_id("tray")
            .and_then(|t| t.rect().ok().flatten())
            .map(|r| {
                let p = r.position.to_physical::<i32>(1.);
                (p.x, p.y)
            })
    });
    let monitor = anchor
        .and_then(|(x, y)| w.monitor_from_point(x.into(), y.into()).ok().flatten())
        .or_else(|| w.primary_monitor().ok().flatten());
    if let Some(m) = monitor {
        let area = m.work_area();
        let rect = |p: &PhysicalPosition<i32>, size: &tauri::PhysicalSize<u32>| {
            (p.x, p.y, p.x + size.width as i32, p.y + size.height as i32)
        };
        let (x, y) = crate::position::calculate(
            rect(&area.position, &area.size),
            rect(m.position(), m.size()),
            m.scale_factor(),
            cursor,
            crate::position::overflow(),
        );
        w.set_position(PhysicalPosition::new(x, y)).map_err(|_| "read")?;
    }
    if !w.is_visible().map_err(|_| "read")? {
        w.show().map_err(|_| "read")?;
    }
    w.set_focus().map_err(|_| "read")?;
    if let Some(request) = store.panel.lock().map_err(|_| "read")?.request.as_mut() {
        request.presented = true;
    }
    Ok(true)
}
