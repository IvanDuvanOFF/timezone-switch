use crate::{position::calculate, preferences::Data, support::*, zones};
use serde_json::json;
fn strs(xs: &[&str]) -> Vec<String> {
    xs.iter().map(|x| x.to_string()).collect()
}
#[test]
fn b04_01_legacy_defaults_and_roundtrip() {
    let legacy = json!({"prefs":{"language":"ru","shortcut":"Alt+Shift+T","theme":"system","autostart":false,"notifications":true},"favorites":["gn:590031","Helsinki","gn:593116","Athens","London"],"recent":["London"],"warning":"shortcut"});
    let data: Data = serde_json::from_value(legacy.clone()).unwrap();
    assert!(data.prefs.sync_region);
    assert_eq!(data.warning, "");
    let again: Data = serde_json::from_value(serde_json::to_value(&data).unwrap()).unwrap();
    assert_eq!(again.favorites, data.favorites);
    assert_eq!(again.recent, data.recent);
    assert_eq!(again.prefs.language, "ru");
    assert_eq!(again.prefs.theme, "system");
    assert_eq!(again.prefs.shortcut, "Alt+Shift+T");
    assert!(again.prefs.notifications);
    let mut explicit = legacy;
    explicit["prefs"]["sync_region"] = json!(false);
    let d: Data = serde_json::from_value(explicit).unwrap();
    let round: Data = serde_json::from_value(serde_json::to_value(d).unwrap()).unwrap();
    assert!(!round.prefs.sync_region);
    let d = Data::default();
    assert_eq!(d.prefs.language, "ru");
    assert_eq!(d.prefs.theme, "system");
    assert!(d.prefs.notifications);
    assert!(d.prefs.sync_region);
    assert!(!d.prefs.autostart);
}
#[test]
fn b04_02_recent_limit_and_order() {
    let mut d = Data::default();
    for id in [
        "Moscow",
        "London",
        "Helsinki",
        "Tokyo",
        "Delhi",
        "Kathmandu",
        "gn:593116",
        "Helsinki",
    ] {
        d.remember(id.into());
    }
    let expected = strs(&[
        "Helsinki",
        "gn:593116",
        "Kathmandu",
        "Delhi",
        "Tokyo",
        "London",
    ]);
    assert_eq!(d.recent, expected);
    let round: Data = serde_json::from_value(serde_json::to_value(d).unwrap()).unwrap();
    assert_eq!(round.recent, expected);
}
#[test]
fn b04_03_active_only_first_and_current() {
    let s = fixture_snapshot();
    for (recent, expected) in [
        (vec![NARVA_ID, HELSINKI_ID], Some(NARVA_ID)),
        (vec![LONDON_ID, HELSINKI_ID], None),
        (vec!["unknown", HELSINKI_ID], None),
        (vec![], None),
    ] {
        assert_eq!(s.active(&strs(&recent)).map(|c| c.id), expected);
    }
    assert!(fixture_snapshot_current(GMT, GMT, "12:00", "2026-01-15", 0)
        .active(&strs(&[NARVA_ID]))
        .is_none());
}
#[test]
fn b04_04_tray_language_and_active() {
    let mut d = Data::default();
    d.favorites = strs(&[NARVA_ID, HELSINKI_ID, VILNIUS_ID, NARVA_ID, "unknown"]);
    let original = d.favorites.clone();
    let active = zones::city(NARVA_ID).unwrap();
    for lang in ["ru", "en"] {
        d.prefs.language = lang.into();
        let rows = d.tray_entries(Some(active));
        assert_eq!(rows.len(), 3);
        assert_eq!(rows.iter().filter(|r| r.1.ends_with("\t●")).count(), 1);
        assert_eq!(rows[0].0.id, NARVA_ID);
        assert!(!rows[0].2);
        let c = rows[0].0;
        let label = if lang == "ru" {
            format!("{} · {}\t●", c.ru, c.country_ru)
        } else {
            format!("{} · {}\t●", c.en, c.country)
        };
        assert_eq!(rows[0].1, label);
        assert_eq!(d.favorites, original);
    }
    d.favorites.retain(|id| id != NARVA_ID);
    let rows = d.tray_entries(Some(active));
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[2].0.id, NARVA_ID);
    assert!(rows[2].2);
    assert!(rows[2].1.ends_with("\t●"));
    assert!(d.tray_entries(None).iter().all(|r| !r.1.contains('●')));
    d.favorites.clear();
    assert!(d.tray_entries(None).is_empty());
}
#[test]
fn b04_05_tray_anchors() {
    let w = (0, 0, 1920, 1040);
    let screen = (0, 0, 1920, 1080);
    assert_eq!(calculate(w, screen, 1., None, None), (1572, 592));
    assert_eq!(calculate(w, screen, 1.5, None, None), (1398, 368));
    assert_eq!(
        calculate((-1920, 0, 0, 1040), (-1920, 0, 0, 1080), 1., None, None),
        (-348, 592)
    );
    assert_eq!(
        calculate((40, 0, 1920, 1080), screen, 1., None, None),
        (48, 632)
    );
    assert_eq!(
        calculate((0, 40, 1920, 1080), screen, 1., None, None),
        (1572, 48)
    );
}
#[test]
fn b04_06_cursor_placement() {
    let w = (0, 0, 1920, 1040);
    let s = (0, 0, 1920, 1080);
    for (scale, cursor, expected) in [
        (1., (0, 0), (8, 8)),
        (1., (960, 520), (968, 528)),
        (1., (1919, 1039), (1571, 591)),
        (1.5, (0, 0), (12, 12)),
        (1.5, (960, 520), (972, 0)),
        (1.5, (1919, 1039), (1397, 367)),
        (1.25, (0, 0), (10, 10)),
    ] {
        let p = calculate(w, s, scale, Some(cursor), None);
        assert_eq!(p, expected, "scale {scale}, cursor {cursor:?}");
        let width = (340.0_f64 * scale).round() as i32;
        let height = (440.0_f64 * scale).round() as i32;
        assert!(p.0 >= 0 && p.1 >= 0 && p.0 + width <= 1920 && p.1 + height <= 1040);
    }
    assert_eq!(
        calculate(
            (-1920, 0, 0, 1040),
            (-1920, 0, 0, 1080),
            1.,
            Some((-960, 520)),
            None
        ),
        (-952, 528)
    );
}
#[test]
fn b04_07_flyout_and_small_work() {
    let w = (0, 0, 1920, 1040);
    let s = (0, 0, 1920, 1080);
    let f = (1570, 800, 1900, 1030);
    assert_eq!(calculate(w, s, 1., None, Some(f)), (1222, 592));
    assert_eq!(calculate(w, s, 1.5, None, Some(f)), (1048, 368));
    assert_eq!(
        calculate(
            (-1920, 0, 0, 1040),
            (-1920, 0, 0, 1080),
            1.,
            None,
            Some((-350, 800, -20, 1030))
        ),
        (-698, 592)
    );
    assert_eq!(calculate(w, s, 1., None, Some(w)), (1572, 592));
    assert_eq!(
        calculate((0, 0, 200, 200), (0, 0, 200, 200), 1., None, None),
        (0, 0)
    );
}

#[test]
fn b04_08_negative_monitor_physical_bounds_at_both_scales() {
    let work = (-1920, -1080, 0, -40);
    let screen = (-1920, -1080, 0, 0);
    let overflow = (-350, -280, -20, -50);
    for (scale, size, cursor, flyout, bounds) in [
        (1., (340, 440), Some((-1920, -1080)), None, (-1912, -1072, -1572, -632)),
        (1.5, (510, 660), Some((-1920, -1080)), None, (-1908, -1068, -1398, -408)),
        (1., (340, 440), Some((-1, -41)), None, (-349, -489, -9, -49)),
        (1.5, (510, 660), Some((-1, -41)), None, (-523, -713, -13, -53)),
        (1.5, (510, 660), Some((-960, -560)), None, (-948, -1080, -438, -420)),
        (1., (340, 440), None, Some(overflow), (-698, -488, -358, -48)),
        (1.5, (510, 660), None, Some(overflow), (-872, -712, -362, -52)),
    ] {
        let (x, y) = calculate(work, screen, scale, cursor, flyout);
        assert_eq!((x, y, x + size.0, y + size.1), bounds);
    }
}
