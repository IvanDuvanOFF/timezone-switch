//! Developer smoke probe. Only the read path reaches Windows.
#[path = "../src/preferences.rs"]
mod preferences;
#[path = "../src/region.rs"]
mod region;
#[path = "../src/zones.rs"]
mod zones;
use preferences::Data;
use std::sync::Mutex;
use zones::{apply, Snapshot, SystemZone, Windows};
struct Simulated {
    zone: Mutex<String>,
    mode: &'static str,
}
impl SystemZone for Simulated {
    fn snapshot(&self) -> Result<Snapshot, &'static str> {
        let mut view = Windows.snapshot()?;
        view.current.zone = self.zone.lock().unwrap().clone();
        Ok(view)
    }
    fn set(&self, id: &str) -> Result<(), &'static str> {
        match self.mode {
            "write" => return Err("write"),
            "mismatch" => (),
            _ => *self.zone.lock().unwrap() = id.to_string(),
        }
        Ok(())
    }
}
#[path = "../src/position.rs"]
mod position;

struct FakeRegion {
    value: Mutex<String>,
    writes: Mutex<Vec<String>>,
    mode: &'static str,
}
impl region::UserRegion for FakeRegion {
    fn read(&self) -> Result<String, &'static str> {
        if self.mode == "off" {
            panic!("disabled region was accessed")
        }
        if self.mode == "region_read" {
            return Err("region_read");
        }
        Ok(self.value.lock().unwrap().clone())
    }
    fn set(&self, code: &str) -> Result<(), &'static str> {
        self.writes.lock().unwrap().push(code.into());
        match self.mode {
            "region_write" | "region_unsupported" => Err(self.mode),
            "region_mismatch" => Ok(()),
            _ => {
                *self.value.lock().unwrap() = code.into();
                Ok(())
            }
        }
    }
}
fn selection_checks() -> serde_json::Value {
    let zone = Simulated {
        mode: "write",
        zone: Mutex::new("FLE Standard Time".into()),
    };
    let mut geo = FakeRegion {
        mode: "success",
        value: Mutex::new("GB".into()),
        writes: Mutex::new(vec![]),
    };
    let mut data = Data::default();
    assert!(data.prefs.sync_region);
    data.favorites = ["gn:590031", "Helsinki", "gn:593116", "Athens", "London"]
        .map(String::from)
        .to_vec();
    data.recent = vec!["London".into()];
    let mut old = serde_json::to_value(&data).unwrap();
    old["prefs"].as_object_mut().unwrap().remove("sync_region");
    let mut restored: Data = serde_json::from_value(old).unwrap();
    assert!(restored.prefs.sync_region);
    assert_eq!(restored.favorites, data.favorites);
    assert_eq!(restored.recent, data.recent);
    restored.prefs.sync_region = false;
    let off: Data = serde_json::from_slice(&serde_json::to_vec(&restored).unwrap()).unwrap();
    assert!(!off.prefs.sync_region);
    for (id, code) in [
        ("gn:590031", "EE"),
        ("Helsinki", "FI"),
        ("gn:593116", "LT"),
        ("gn:590031", "EE"),
    ] {
        let result = region::apply(&zone, &geo, id, true).unwrap();
        result.region.unwrap();
        assert_eq!(result.city.code, code);
        data.remember(id.into());
        let view = zone.snapshot().unwrap();
        let active = view.active(&data.recent);
        assert_eq!(active.unwrap().id, id);
        let entries = data.tray_entries(active);
        assert_eq!(
            entries
                .iter()
                .filter(|(_, name, _)| name.ends_with("\t●"))
                .count(),
            1
        );
        assert!(entries
            .iter()
            .any(|(c, name, extra)| c.id == id && name.ends_with("\t●") && !*extra));
    }
    let view = zone.snapshot().unwrap();
    assert!(view.active(&[]).is_none());
    assert!(view.active(&["London".into()]).is_none());
    let mut unstarred: Data = serde_json::from_slice(&serde_json::to_vec(&data).unwrap()).unwrap();
    unstarred.favorites.remove(0);
    let entries = unstarred.tray_entries(view.active(&unstarred.recent));
    assert_eq!(entries.len(), unstarred.favorites.len() + 1);
    assert!(entries
        .last()
        .is_some_and(|(city, text, separate)| city.id == "gn:590031"
            && *separate
            && text.ends_with("\t●")));
    assert!(unstarred
        .tray_entries(None)
        .iter()
        .all(|(_, text, _)| !text.contains('●')));
    // A repeat selection must correct an independently changed user region.
    *geo.value.lock().unwrap() = "FI".into();
    region::apply(&zone, &geo, "gn:590031", true)
        .unwrap()
        .region
        .unwrap();
    assert_eq!(*geo.writes.lock().unwrap(), ["EE", "FI", "LT", "EE", "EE"]);
    assert!(region::apply(&zone, &geo, "London", true).is_err());
    assert_eq!(geo.writes.lock().unwrap().len(), 5);
    geo.mode = "off";
    region::apply(&zone, &geo, "Helsinki", off.prefs.sync_region)
        .unwrap()
        .region
        .unwrap();
    for mode in [
        "region_read",
        "region_write",
        "region_mismatch",
        "region_unsupported",
    ] {
        geo.mode = mode;
        assert_eq!(
            region::apply(&zone, &geo, "Helsinki", true).unwrap().region,
            Err(mode)
        );
    }
    geo.mode = "success";
    let change = Simulated {
        mode: "success",
        zone: Mutex::new("GMT Standard Time".into()),
    };
    region::apply(&change, &geo, "Helsinki", true)
        .unwrap()
        .region
        .unwrap();
    assert_eq!(&*change.zone.lock().unwrap(), "FLE Standard Time");
    assert_eq!(&*geo.value.lock().unwrap(), "FI");
    serde_json::json!({"data":data,"snapshot":view.search("",&data.favorites,&data.recent,0)})
}
fn main() {
    let sample = selection_checks();
    if std::env::args().any(|arg| arg == "--preview") {
        println!("{sample}");
        return;
    }
    let initial = Windows.snapshot().unwrap();
    let mut count = 0;
    for line in include_str!("../src/cities.tsv").lines() {
        let id = line.split('\t').next().unwrap();
        assert!(initial.resolve(zones::city(id).unwrap()).is_some(), "{id}");
        count += 1;
    }
    assert_eq!(count, 95);
    let search = |q: &str| initial.search(q, &[], &[], 0);
    for (q, id) in [
        ("Vilnius", "gn:593116"),
        ("Дубай", "Dubai"),
        ("München", "gn:2867714"),
        ("Москва", "Moscow"),
        ("Катманду", "Kathmandu"),
    ] {
        let result = search(q);
        assert_eq!(result.cities[0].city.id, id, "{q}");
    }
    assert!(search("Виль")
        .cities
        .iter()
        .any(|r| r.city.id == "gn:593116"));
    for (month, n) in [(1, 120), (7, 180)] {
        let t = windows_sys::Win32::Foundation::SYSTEMTIME {
            wYear: 2026,
            wMonth: month,
            wDay: 15,
            wHour: 12,
            ..Default::default()
        };
        let view = Windows::at(t).unwrap();
        let result = view.search("Vilnius", &[], &[], 0);
        assert_eq!(result.cities[0].offset, n);
        assert_eq!(result.cities[0].city.zone, "FLE Standard Time");
        let q = format!("+{}", n / 60);
        let pages = view.search(&q, &[], &[], 0).total.div_ceil(50);
        assert!((0..pages).any(|p| view
            .search(&q, &[], &[], p)
            .cities
            .iter()
            .any(|r| r.city.id == "gn:593116")));
    }
    for (id, minutes) in [
        ("Vancouver", -420),
        ("gn:5946768", -360),
        ("gn:6183235", -300),
    ] {
        let c = initial.search("", &[id.to_string()], &[], 0);
        println!("{} {}", c.cities[0].city.en, c.cities[0].offset);
        assert_eq!(c.cities[0].offset, minutes)
    }
    for (q, name) in [("+05:45", "Kathmandu"), ("+05:30", "Delhi")] {
        assert!(search(q).cities.iter().any(|r| r.city.id == name))
    }
    let london = search("London");
    assert_eq!(london.cities[0].city.id, "London");
    let other = london
        .cities
        .iter()
        .find(|r| r.city.en == "London" && r.city.country != "United Kingdom")
        .unwrap();
    let ids = vec![String::from("London"), String::from(other.city.id)];
    let stored: Vec<String> = serde_json::from_slice(&serde_json::to_vec(&ids).unwrap()).unwrap();
    let saved = initial.search("", &stored, &[], 0);
    assert_eq!(saved.cities.len(), 2);
    assert!(search("a").total > 50 && search("a").cities.len() == 50);
    assert!(search("+25").cities.is_empty());
    let same = Simulated {
        mode: "write",
        zone: Mutex::new("FLE Standard Time".into()),
    };
    let city = apply(&same, "gn:593116").unwrap();
    let view = same.snapshot().unwrap();
    assert_eq!(
        view.search("", &[], &[city.id.into(), "Helsinki".into()], 0)
            .last
            .unwrap()
            .id,
        city.id
    );
    for mode in ["write", "mismatch", "success"] {
        let simulated = Simulated {
            mode,
            zone: Mutex::new("Russian Standard Time".into()),
        };
        assert!(apply(&simulated, "Moscow").is_ok());
        assert_eq!(
            apply(&simulated, "London").err(),
            if mode == "success" { None } else { Some(mode) }
        );
    }
    let _ = position::overflow();
    for scale in [1., 1.5] {
        for x in [-1920, 0] {
            let work = (x, 0, x + 1920, 1040);
            let screen = (x, 0, x + 1920, 1080);
            let flyout = (x + 1570, 800, x + 1900, 1030);
            let w = (340. * scale) as i32;
            let h = (440. * scale) as i32;
            let g = (8. * scale) as i32;
            assert_eq!(
                position::calculate(work, screen, scale, None, None),
                (x + 1920 - w - g, 1040 - h - g)
            );
            let (a, b) = position::calculate(work, screen, scale, None, Some(flyout));
            assert!(a + w <= flyout.0 || b + h <= flyout.1);
            for p in [(x, 0), (x + 960, 520), (x + 1919, 1039)] {
                let (a, b) = position::calculate(work, screen, scale, Some(p), None);
                assert!(a >= x && a + w <= x + 1920 && b >= 0 && b + h <= 1040)
            }
        }
    }
    assert_eq!(
        Windows.snapshot().unwrap().current.zone,
        initial.current.zone
    );
    println!("Read-only catalog, adapter and geometry checks passed");
}
