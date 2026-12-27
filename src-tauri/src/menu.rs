use crate::{preferences::Data, state::Store};
use std::sync::atomic::Ordering::SeqCst;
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
    if app
        .get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false))
    {
        hide(app.clone())
    } else {
        open(app, "search", None)
    }
}
#[tauri::command]
pub fn hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
        let _ = w.emit("hidden", ());
    }
}
#[tauri::command]
pub fn ready(app: AppHandle) {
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
    store.ready.store(true, SeqCst);
    let page = store.page.lock().unwrap().take();
    if let Some((p, cursor)) = page {
        open(&app, &p, cursor)
    }
}
pub fn open(app: &AppHandle, page: &str, cursor: Option<crate::position::Point>) {
    let store = app.state::<Store>();
    if store.pending.load(SeqCst) {
        return;
    }
    {
        let mut queue = store.page.lock().unwrap();
        if !store.ready.load(SeqCst) {
            *queue = Some((page.into(), cursor));
            return;
        }
    }
    let Some(w) = app.get_webview_window("main") else {
        return;
    };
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
        let _ = w.set_position(PhysicalPosition::new(x, y));
    }
    let _ = w.show();
    let _ = w.set_focus();
    let _ = w.emit("open", page);
}
