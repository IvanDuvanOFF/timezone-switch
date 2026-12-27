use crate::zones::{self, City};
use serde::{Deserialize, Serialize};

fn sync_default() -> bool {
    true
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Prefs {
    pub language: String,
    pub shortcut: String,
    pub theme: String,
    pub autostart: bool,
    pub notifications: bool,
    #[serde(default = "sync_default")]
    pub sync_region: bool,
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
                sync_region: true,
            },
            favorites: ["Moscow", "Novosibirsk", "London", "New York", "Tokyo"]
                .map(String::from)
                .to_vec(),
            recent: vec![],
            warning: String::new(),
        }
    }
}

impl Data {
    pub fn remember(&mut self, id: String) {
        self.recent.retain(|v| v != &id);
        self.recent.insert(0, id);
        self.recent.truncate(6);
    }

    pub fn tray_entries(&self, active: Option<City>) -> Vec<(City, String, bool)> {
        let mut seen = std::collections::HashSet::new();
        let favorites = self
            .favorites
            .iter()
            .filter_map(|id| zones::city(id).ok())
            .map(|city| (city, false));
        let extra = active.map(|city| (city, true));
        favorites
            .chain(extra)
            .filter(|(city, _)| seen.insert(city.id))
            .map(|(city, separate)| {
                let (name, country) = if self.prefs.language == "ru" {
                    (city.ru, city.country_ru)
                } else {
                    (city.en, city.country)
                };
                let marker = if active.is_some_and(|c| c.id == city.id) {
                    "\t●"
                } else {
                    ""
                };
                (city, format!("{name} · {country}{marker}"), separate)
            })
            .collect()
    }
}
