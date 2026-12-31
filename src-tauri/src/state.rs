use crate::preferences::{Data, Prefs};
use crate::{menu, orchestration::Panel, zones};
use std::{
    path::PathBuf,
    sync::{atomic::AtomicBool, Mutex},
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

pub struct Store {
    pub data: Mutex<Data>,
    pub os: Box<dyn zones::SystemZone>,
    pub region: Box<dyn crate::region::UserRegion>,
    pub pending: AtomicBool,
    pub panel: Mutex<Panel>,
    path: PathBuf,
}
impl Store {
    pub fn init(app: &AppHandle) -> tauri::Result<Self> {
        let path = if crate::smoke() {
            std::env::temp_dir().join(format!("timezone-smoke-{}.json", std::process::id()))
        } else {
            app.path().app_config_dir()?.join("preferences.json")
        };
        let mut data = crate::orchestration::load_path(&path);
        data.prefs.autostart = app.autolaunch().is_enabled().unwrap_or(false);
        if !crate::smoke()
            && app
                .global_shortcut()
                .register(data.prefs.shortcut.as_str())
                .is_err()
        {
            data.warning = "shortcut".into()
        }
        Ok(Self {
            data: Mutex::new(data),
            os: Box::new(zones::Windows),
            region: Box::new(crate::region::WindowsRegion),
            pending: false.into(),
            panel: Mutex::new(Panel::default()),
            path,
        })
    }
    pub fn save(&self, data: &Data) -> Result<(), &'static str> {
        if crate::smoke() {
            return Err("save");
        }
        crate::orchestration::save_path(&self.path, data)
    }
}
#[tauri::command]
pub fn load(store: State<'_, Store>, city_token: Option<u32>) -> Result<Data, &'static str> {
    if let Some(token) = city_token {
        store
            .panel
            .lock()
            .map_err(|_| "read")?
            .accept_city(&store.pending, token)?;
    }
    Ok(store.data.lock().map_err(|_| "save")?.clone())
}
#[tauri::command]
pub fn favorite(app: AppHandle, store: State<'_, Store>, id: String) -> Result<Data, &'static str> {
    crate::orchestration::favorite(
        &store.data,
        id,
        &NativeSettings {
            app: &app,
            store: &store,
        },
    )
}
fn startup(app: &AppHandle, on: bool) -> Result<(), &'static str> {
    let manager = app.autolaunch();
    (if on {
        manager.enable()
    } else {
        manager.disable()
    })
    .map_err(|_| "autostart")
}
#[tauri::command]
pub fn preferences(
    app: AppHandle,
    store: State<'_, Store>,
    prefs: Prefs,
) -> Result<Data, &'static str> {
    if crate::smoke() {
        return Err("save");
    }
    crate::orchestration::preferences(
        &store.data,
        prefs,
        &NativeSettings {
            app: &app,
            store: &store,
        },
    )
}

struct NativeSettings<'a> {
    app: &'a AppHandle,
    store: &'a Store,
}
impl crate::orchestration::SettingsEffects for NativeSettings<'_> {
    fn save(&self, data: &Data) -> Result<(), &'static str> {
        self.store.save(data)
    }
    fn register(&self, shortcut: &str) -> Result<(), &'static str> {
        self.app
            .global_shortcut()
            .register(shortcut)
            .map_err(|_| "shortcut")
    }
    fn unregister(&self, shortcut: &str) {
        let _ = self.app.global_shortcut().unregister(shortcut);
    }
    fn startup(&self, on: bool) -> Result<(), &'static str> {
        startup(self.app, on)
    }
    fn update(&self, data: &Data) {
        menu::update(self.app, data);
    }
}
