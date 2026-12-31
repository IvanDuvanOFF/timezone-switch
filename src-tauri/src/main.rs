#![windows_subsystem = "windows"]
#[cfg(target_env = "gnu")]
mod loader;
mod menu;
mod orchestration;
mod position;
mod preferences;
mod region;
mod state;
mod zones;
use state::Store;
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
async fn apply_city(app: AppHandle, id: String, token: u32) -> Result<(), &'static str> {
    if smoke() {
        return Err("write");
    }
    let store = app.state::<Store>();
    store
        .panel
        .lock()
        .map_err(|_| "read")?
        .begin_apply(&store.pending, token)?;
    let handle = app.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let store = handle.state::<Store>();
        orchestration::apply(
            &store.data,
            store.os.as_ref(),
            store.region.as_ref(),
            id,
            |data| store.save(data),
        )
    })
    .await
    .unwrap_or(Err("write"));
    orchestration::complete(&store.pending, outcome, &NativeApply(&app, Some(token)))
}
struct NativeApply<'a>(&'a AppHandle, Option<u32>);
impl orchestration::ApplyEffects for NativeApply<'_> {
    fn refresh(&self) {
        menu::refresh(self.0);
    }
    fn hide(&self) {
        menu::hide_request(self.0, self.1);
    }
    fn notify(&self, city: zones::City, prefs: &preferences::Prefs) {
        let ru = prefs.language == "ru";
        let _ = self
            .0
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
                menu::dismiss_unfocused(w.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            apply_city,
            exit,
            menu::ready,
            menu::hide,
            menu::present,
            state::load,
            state::favorite,
            state::preferences
        ])
        .run(tauri::generate_context!())
        .expect("Timezone Switch");
}
