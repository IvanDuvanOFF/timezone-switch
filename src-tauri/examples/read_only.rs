//! Developer smoke probe. Only the read path reaches Windows.
#[path = "../src/zones.rs"]
mod zones;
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
fn main() {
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
