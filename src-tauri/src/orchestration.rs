//! Injectable decision flow shared by IPC/tray routes; native effects stay at the boundary.
use crate::{
    position::Point,
    preferences::{Data, Prefs},
    region,
    zones::{self, City, SystemZone},
};
use std::{
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        Mutex,
    },
};

pub fn begin(pending: &AtomicBool) -> Result<(), &'static str> {
    if pending.swap(true, SeqCst) {
        Err("busy")
    } else {
        Ok(())
    }
}
pub fn can_open(pending: &AtomicBool) -> bool {
    !pending.load(SeqCst)
}

#[derive(Default)]
pub struct Panel {
    generation: u32,
    pub request: Option<PanelRequest>,
    offered_city: Option<PanelRequest>,
    queued: Option<(String, Option<Point>)>,
    ready: bool,
}
pub struct PanelRequest {
    pub token: u32,
    target: String,
    pub cursor: Option<Point>,
    pub presented: bool,
}
pub enum PanelEffect {
    Open { token: u32, target: String },
    Hide,
    None,
}

// All decisions run under Store::panel, including the write's token check
// and acquisition. Execute the returned window effect only after unlocking.
impl Panel {
    pub fn begin_apply(&mut self, pending: &AtomicBool, token: u32) -> Result<(), &'static str> {
        if self.request.as_ref().map(|r| r.token) != Some(token) {
            return Err("cancelled");
        }
        begin(pending)?;
        self.offered_city = None;
        Ok(())
    }

    pub fn ready(&mut self) -> Option<(String, Option<Point>)> {
        self.ready = true;
        self.queued.take()
    }

    pub fn open(&mut self, pending: &AtomicBool, target: &str, cursor: Option<Point>) -> PanelEffect {
        if !can_open(pending) {
            return PanelEffect::None;
        }
        if !self.ready {
            self.queued = Some((target.into(), cursor));
            return PanelEffect::None;
        }
        self.generation = self.generation.wrapping_add(1);
        let token = self.generation;
        let next = PanelRequest {
            token,
            target: target.into(),
            cursor,
            presented: false,
        };
        // A dropped city event must never displace a recovering owner.
        // Only Vue's initial load accepts an offer. Offers never block opens.
        if target.starts_with("city:") {
            self.offered_city = Some(next);
        } else {
            self.offered_city = None;
            self.request = Some(next);
        }
        PanelEffect::Open {
            token,
            target: target.into(),
        }
    }

    pub fn accept_city(&mut self, pending: &AtomicBool, token: u32) -> Result<(), &'static str> {
        if !can_open(pending) || self.offered_city.as_ref().map(|r| r.token) != Some(token) {
            return Err("cancelled");
        }
        self.request = self.offered_city.take();
        Ok(())
    }

    pub fn toggle(&mut self, pending: &AtomicBool, visible: bool) -> PanelEffect {
        if !can_open(pending) {
            return PanelEffect::None;
        }
        let preparing = self
            .request
            .as_ref()
            .is_some_and(|r| !r.presented && !r.target.starts_with("city:"));
        if visible || preparing || self.queued.is_some() {
            self.dismiss()
        } else {
            self.open(pending, "search", None)
        }
    }

    pub fn dismiss_request(&mut self, token: Option<u32>) -> PanelEffect {
        let current = self.request.as_ref().map(|r| r.token);
        let offered = self.offered_city.as_ref().map(|r| r.token);
        if token == current || (token.is_some() && token == offered) {
            self.dismiss()
        } else {
            PanelEffect::None
        }
    }

    pub fn dismiss(&mut self) -> PanelEffect {
        self.request = None;
        self.offered_city = None;
        self.queued = None;
        PanelEffect::Hide
    }
}

pub fn apply(
    data: &Mutex<Data>,
    zone: &dyn SystemZone,
    region: &dyn region::UserRegion,
    id: String,
    save: impl FnOnce(&Data) -> Result<(), &'static str>,
) -> Result<(City, Prefs), &'static str> {
    let sync = data.lock().map_err(|_| "save")?.prefs.sync_region;
    let applied = region::apply(zone, region, &id, sync)?;
    let mut data = data.lock().map_err(|_| "save")?;
    data.remember(id);
    let saved = save(&data);
    applied.region?;
    saved?;
    Ok((applied.city, data.prefs.clone()))
}

pub trait ApplyEffects {
    fn refresh(&self);
    fn hide(&self);
    fn notify(&self, city: City, prefs: &Prefs);
}
pub fn complete(
    pending: &AtomicBool,
    outcome: Result<(City, Prefs), &'static str>,
    effects: &impl ApplyEffects,
) -> Result<(), &'static str> {
    effects.refresh();
    pending.store(false, SeqCst);
    let (city, prefs) = outcome?;
    effects.hide();
    if prefs.notifications {
        effects.notify(city, &prefs);
    }
    Ok(())
}

pub fn load_path(path: &Path) -> Data {
    fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}
pub fn save_path(path: &Path, data: &Data) -> Result<(), &'static str> {
    let tmp = path.with_extension("tmp");
    fs::create_dir_all(path.parent().unwrap())
        .and_then(|_| fs::write(&tmp, serde_json::to_vec(data)?))
        .and_then(|_| fs::rename(tmp, path))
        .map_err(|_| "save")
}

pub trait SettingsEffects {
    fn save(&self, data: &Data) -> Result<(), &'static str>;
    fn register(&self, shortcut: &str) -> Result<(), &'static str>;
    fn unregister(&self, shortcut: &str);
    fn startup(&self, on: bool) -> Result<(), &'static str>;
    fn update(&self, data: &Data);
}
pub fn favorite(
    data: &Mutex<Data>,
    id: String,
    effects: &impl SettingsEffects,
) -> Result<Data, &'static str> {
    zones::city(&id)?;
    let mut guard = data.lock().map_err(|_| "save")?;
    let mut data = guard.clone();
    if data.favorites.contains(&id) {
        data.favorites.retain(|v| v != &id);
    } else {
        data.favorites.push(id);
    }
    effects.save(&data)?;
    *guard = data.clone();
    drop(guard);
    effects.update(&data);
    Ok(data)
}
pub fn preferences(
    data: &Mutex<Data>,
    prefs: Prefs,
    effects: &impl SettingsEffects,
) -> Result<Data, &'static str> {
    if !matches!(prefs.language.as_str(), "ru" | "en")
        || !matches!(prefs.theme.as_str(), "light" | "dark" | "system")
    {
        return Err("save");
    }
    let mut guard = data.lock().map_err(|_| "save")?;
    let mut data = guard.clone();
    let old = &guard.prefs;
    let hotkey = old.shortcut != prefs.shortcut;
    if hotkey {
        if !prefs.shortcut.contains('+') || prefs.shortcut.len() > 64 {
            return Err("shortcut");
        }
        effects.register(&prefs.shortcut)?;
        data.warning.clear();
    }
    let auto = old.autostart != prefs.autostart;
    data.prefs = prefs;
    let outcome = (|| {
        if auto {
            effects.startup(data.prefs.autostart)?;
        }
        if let Err(e) = effects.save(&data) {
            if auto {
                let _ = effects.startup(old.autostart);
            }
            return Err(e);
        }
        Ok(())
    })();
    if let Err(e) = outcome {
        if hotkey {
            effects.unregister(&data.prefs.shortcut);
        }
        return Err(e);
    }
    if hotkey && guard.warning.is_empty() {
        effects.unregister(&old.shortcut);
    }
    *guard = data.clone();
    drop(guard);
    effects.update(&data);
    Ok(data)
}
