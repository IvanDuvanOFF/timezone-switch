#![windows_subsystem = "windows"]
#[cfg(target_env = "gnu")]
mod loader;
mod menu;
mod position;
mod preferences;
mod region;
mod state;
mod zones;
use state::Store;
use std::sync::atomic::Ordering::SeqCst;
use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_global_shortcut::ShortcutState;
use tauri_plugin_notification::NotificationExt;

fn smoke() -> bool {
    std::env::args_os().any(|arg| arg == "--read-only-smoke")
}

#[tauri::command]
async fn snapshot(
    app: AppHandle,
    query: String,
    page: usize,
) -> Result<zones::Results, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<Store>();
        let data = store.data.lock().map_err(|_| "read")?.clone();
        let snapshot = store.os.snapshot()?;
        Ok(snapshot.search(&query, &data.favorites, &data.recent, page))
    })
    .await
    .map_err(|_| "read")?
}
#[tauri::command]
fn exit(app: AppHandle) {
    app.exit(0)
}
#[tauri::command]
async fn apply_city(app: AppHandle, id: String) -> Result<(), &'static str> {
    if smoke() {
        return Err("write");
    }
    let store = app.state::<Store>();
    if store.pending.swap(true, SeqCst) {
        return Err("busy");
    }
    let handle = app.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let store = handle.state::<Store>();
        let sync = store.data.lock().map_err(|_| "save")?.prefs.sync_region;
        let applied = region::apply(store.os.as_ref(), store.region.as_ref(), &id, sync)?;
        let mut data = store.data.lock().map_err(|_| "save")?;
        data.remember(id);
        let saved = store.save(&data);
        applied.region?;
        saved?;
        Ok::<_, &'static str>((applied.city, data.prefs.clone()))
    })
    .await
    .unwrap_or(Err("write"));
    menu::refresh(&app);
    store.pending.store(false, SeqCst);
    let (city, prefs) = outcome?;
    menu::hide(app.clone());
    if prefs.notifications {
        let ru = prefs.language == "ru";
        let _ = app
            .notification()
            .builder()
            .title(if ru {
                "Часовой пояс установлен"
            } else {
                "Time zone set"
            })
            .body(if ru { city.ru } else { city.en })
            .show();
    }
    Ok(())
}
fn main() {
    #[cfg(target_env = "gnu")]
    loader::init().expect("Verified WebView2 loader");
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, event| {
                    if event.state() == ShortcutState::Pressed {
                        let cursor = app
                            .cursor_position()
                            .ok()
                            .map(|p| (p.x.round() as i32, p.y.round() as i32));
                        menu::open(app, "search", cursor)
                    }
                })
                .build(),
        )
        .setup(|app| {
            app.manage(Store::init(app.handle())?);
            menu::setup(app.handle())?;
            Ok(())
        })
        .on_window_event(|w, event| {
            if matches!(event, WindowEvent::Focused(false)) {
                let app = w.app_handle().clone();
                tauri::async_runtime::spawn_blocking(move || {
                    std::thread::sleep(std::time::Duration::from_millis(200));
                    if !app.state::<Store>().pending.load(SeqCst)
                        && app
                            .get_webview_window("main")
                            .is_some_and(|w| !w.is_focused().unwrap_or(true))
                    {
                        menu::hide(app)
                    }
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            apply_city,
            exit,
            menu::ready,
            menu::hide,
            state::load,
            state::favorite,
            state::preferences
        ])
        .run(tauri::generate_context!())
        .expect("Timezone Switch");
}
