use crate::{menu, zones};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    sync::{atomic::AtomicBool, Mutex},
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

#[derive(Clone, Deserialize, Serialize)]
pub struct Prefs {
    pub language: String,
    pub shortcut: String,
    pub theme: String,
    pub autostart: bool,
    pub notifications: bool,
}
#[derive(Clone, Deserialize, Serialize)]
pub struct Data {
    pub prefs: Prefs,
    pub favorites: Vec<String>,
    pub recent: Vec<String>,
    #[serde(default, skip_deserializing)]
    pub warning: String,
}
impl Default for Data {
    fn default() -> Self {
        Self {
            prefs: Prefs {
                language: "ru".into(),
                shortcut: "Alt+Shift+T".into(),
                theme: "system".into(),
                autostart: false,
                notifications: true,
            },
            favorites: ["Moscow", "Novosibirsk", "London", "New York", "Tokyo"]
                .map(String::from)
                .to_vec(),
            recent: vec![],
            warning: String::new(),
        }
    }
}
pub struct Store {
    pub data: Mutex<Data>,
    pub os: Box<dyn zones::SystemZone>,
    pub pending: AtomicBool,
    pub page: Mutex<Option<(String, Option<crate::position::Point>)>>,
    pub ready: AtomicBool,
    path: PathBuf,
}
impl Store {
    pub fn init(app: &AppHandle) -> tauri::Result<Self> {
        let path = if crate::smoke() {
            std::env::temp_dir().join(format!("timezone-smoke-{}.json", std::process::id()))
        } else {
            app.path().app_config_dir()?.join("preferences.json")
        };
        let mut data: Data = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        data.prefs.autostart = app.autolaunch().is_enabled().unwrap_or(false);
        if app
            .global_shortcut()
            .register(data.prefs.shortcut.as_str())
            .is_err()
        {
            data.warning = "shortcut".into()
        }
        Ok(Self {
            data: Mutex::new(data),
            os: Box::new(zones::Windows),
            pending: false.into(),
            page: Mutex::new(None),
            ready: false.into(),
            path,
        })
    }
    pub fn save(&self, data: &Data) -> Result<(), &'static str> {
        if crate::smoke() {
            return Err("save");
        }
        let tmp = self.path.with_extension("tmp");
        fs::create_dir_all(self.path.parent().unwrap())
            .and_then(|_| fs::write(&tmp, serde_json::to_vec(data)?))
            .and_then(|_| fs::rename(tmp, &self.path))
            .map_err(|_| "save")
    }
}
#[tauri::command]
pub fn load(store: State<'_, Store>) -> Result<Data, &'static str> {
    Ok(store.data.lock().map_err(|_| "save")?.clone())
}
#[tauri::command]
pub fn favorite(app: AppHandle, store: State<'_, Store>, id: String) -> Result<Data, &'static str> {
    zones::city(&id)?;
    let mut guard = store.data.lock().map_err(|_| "save")?;
    let mut data = guard.clone();
    if data.favorites.contains(&id) {
        data.favorites.retain(|v| v != &id)
    } else {
        data.favorites.push(id)
    }
    store.save(&data)?;
    *guard = data.clone();
    drop(guard);
    menu::update(&app, &data);
    Ok(data)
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
    if !matches!(prefs.language.as_str(), "ru" | "en")
        || !matches!(prefs.theme.as_str(), "light" | "dark" | "system")
    {
        return Err("save");
    }
    let mut guard = store.data.lock().map_err(|_| "save")?;
    let mut data = guard.clone();
    let old = &guard.prefs;
    let hotkey = old.shortcut != prefs.shortcut;
    if hotkey {
        if !prefs.shortcut.contains('+') || prefs.shortcut.len() > 64 {
            return Err("shortcut");
        }
        app.global_shortcut()
            .register(prefs.shortcut.as_str())
            .map_err(|_| "shortcut")?;
        data.warning.clear();
    }
    let auto = old.autostart != prefs.autostart;
    data.prefs = prefs;
    let outcome = (|| {
        if auto {
            startup(&app, data.prefs.autostart)?
        }
        if let Err(e) = store.save(&data) {
            if auto {
                let _ = startup(&app, old.autostart);
            }
            return Err(e);
        }
        Ok(())
    })();
    if let Err(e) = outcome {
        if hotkey {
            let _ = app
                .global_shortcut()
                .unregister(data.prefs.shortcut.as_str());
        }
        return Err(e);
    }
    if hotkey && guard.warning.is_empty() {
        let _ = app.global_shortcut().unregister(old.shortcut.as_str());
    }
    *guard = data.clone();
    drop(guard);
    menu::update(&app, &data);
    Ok(data)
}
