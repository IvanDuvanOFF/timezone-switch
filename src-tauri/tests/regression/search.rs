use crate::support::*;
use crate::zones::{b01_bridge, Snapshot, Windows};
use std::collections::HashSet;
use windows_sys::Win32::Foundation::SYSTEMTIME;

fn fixture() -> Snapshot {
    let mut clocks = fixture_clocks();
    clocks.push(b01_bridge::clock(
        "N. Central Asia Standard Time",
        "19:00",
        "2026-01-15",
        420,
    ));
    clocks.push(b01_bridge::clock(
        "W. Europe Standard Time",
        "13:00",
        "2026-01-15",
        60,
    ));
    b01_bridge::snapshot(
        b01_bridge::clock(GMT, "12:00", "2026-01-15", 0),
        GMT,
        clocks,
    )
}
fn all(s: &Snapshot, q: &str) -> Vec<crate::zones::Row> {
    let first = s.search(q, &[], &[], 0);
    let total = first.total;
    let mut rows = first.cities;
    for p in 1..total.div_ceil(50) {
        rows.extend(s.search(q, &[], &[], p).cities);
    }
    rows
}
fn ids(s: &Snapshot, q: &str) -> Vec<&'static str> {
    all(s, q).iter().map(|r| r.city.id).collect()
}
fn at(month: u16, day: u16, hour: u16, minute: u16) -> Snapshot {
    Windows::at(SYSTEMTIME {
        wYear: 2026,
        wMonth: month,
        wDay: day,
        wHour: hour,
        wMinute: minute,
        ..Default::default()
    })
    .unwrap_or_else(|e| {
        panic!("Windows time zone rules required at 2026-{month:02}-{day:02}T{hour:02}:{minute:02}Z: {e:?}")
    })
}

// Keep page evidence: flattening alone cannot detect truncated or repeated pages.
fn seasonal_filter(
    s: &Snapshot,
    month: u16,
    id: &str,
    query: &str,
    minutes: i64,
    included: bool,
) -> bool {
    let context = format!("2026-{month:02}-15T12:00Z target={id} filter={query}");
    let first = s.search(query, &[], &[], 0);
    let total = first.total;
    assert!(total > 0, "{context}: expected populated filter");
    let pages = total.div_ceil(50);
    let mut distinct = HashSet::new();
    let mut hits = Vec::new();
    let mut lengths = Vec::new();
    let mut collected = 0;
    let mut first = Some(first);
    for p in 0..pages {
        let result = if p == 0 {
            first.take().unwrap()
        } else {
            s.search(query, &[], &[], p)
        };
        assert_eq!(result.total, total, "{context} page={p}: total changed");
        let expected = 50.min(total - 50 * p);
        assert_eq!(result.cities.len(), expected, "{context} page={p}: length");
        lengths.push(result.cities.len());
        for row in result.cities {
            assert_eq!(
                row.offset, minutes,
                "{context} page={p} id={}: offset", row.city.id
            );
            assert!(
                distinct.insert(row.city.id),
                "{context} page={p} id={}: duplicate", row.city.id
            );
            if row.city.id == id {
                hits.push(collected);
            }
            collected += 1;
        }
    }
    let outside = s.search(query, &[], &[], pages);
    println!(
        "TC-006-R2-01 {context} minutes={minutes} included={included} N={total} K={pages} lengths={lengths:?} distinct={} out_of_range={} hits={} hit_index={:?}",
        distinct.len(),
        outside.cities.len(),
        hits.len(),
        hits.first()
    );
    assert_eq!(outside.total, total, "{context} page={pages}: total changed");
    assert!(
        outside.cities.is_empty(),
        "{context} page={pages}: out-of-range rows"
    );
    assert_eq!(collected, total, "{context}: collected length");
    assert_eq!(distinct.len(), total, "{context}: distinct length");
    assert_eq!(
        hits.len(),
        usize::from(included),
        "{context}: target occurrences"
    );
    pages > 1
}
#[test]
fn b02_01_names() {
    let s = fixture();
    for (q, id) in [
        ("Москва", "Moscow"),
        (" MOSCOW ", "Moscow"),
        ("новосиб", "Novosibirsk"),
        ("Novosibirsk", "Novosibirsk"),
        ("Vilnius", VILNIUS_ID),
        ("Виль", VILNIUS_ID),
        ("München", "gn:2867714"),
    ] {
        let result = ids(&s, q);
        assert!(result.contains(&id), "{q}: {id}");
        if matches!(q, "Москва" | " MOSCOW " | "Vilnius") {
            assert_eq!(result[0], id, "{q}");
        }
    }
}
#[test]
fn b02_02_normalization_unknown() {
    let s = fixture();
    let original = ids(&s, "Кёльн");
    assert!(original.contains(&"gn:2886242"));
    for q in ["кельн", " КЁЛЬН "] {
        assert_eq!(ids(&s, q), original, "{q}");
    }
    let r = s.search("zzzx-no-such-city-006", &[], &[], 0);
    assert_eq!(r.total, 0);
    assert!(r.cities.is_empty());
    assert_eq!(
        serde_json::to_value(r).unwrap()["current"],
        serde_json::to_value(s.current.clone()).unwrap()
    );
}
#[test]
fn b02_03_namesakes_and_rank() {
    let s = fixture();
    let london = all(&s, "London");
    assert_eq!(london[0].city.id, "London");
    let ca = london
        .iter()
        .find(|r| r.city.id == "gn:6058560")
        .expect("Canadian London");
    assert_eq!(ca.city.country, "Canada");
    // Catalog population: Ahmedabad 6,357,693 > Agra 1,430,055;
    // Mumbai 12,691,836 > London 8,961,989. Prefix group precedes substring.
    let broad = ids(&s, "a");
    let pos = |id| broad.iter().position(|v| *v == id).unwrap();
    assert!(pos("gn:1279233") < pos("gn:1279259"));
    assert!(pos("gn:1279259") < pos("Mumbai"));
    assert!(pos("Mumbai") < pos("London"));
    let saved = vec!["London".into(), "gn:6058560".into()];
    assert_eq!(s.search("", &saved, &[], 0).cities.len(), 2);
}
#[test]
fn b02_04_pagination() {
    let s = b01_bridge::snapshot(
        b01_bridge::clock(GMT, "12:00", "2026-01-15", 0),
        GMT,
        vec![b01_bridge::clock(GMT, "12:00", "2026-01-15", 0)],
    );
    let first = s.search("a", &[], &[], 0);
    let total = first.total;
    assert!(total > 50);
    let result = ids(&s, "a");
    assert_eq!(result.len(), total);
    assert_eq!(result.iter().collect::<HashSet<_>>().len(), total);
    assert_eq!(result, ids(&s, "a"));
    for p in 0..total.div_ceil(50) {
        let page = s.search("a", &[], &[], p);
        assert_eq!(page.total, total);
        assert_eq!(
            page.cities.len(),
            if p == total.div_ceil(50) - 1 {
                1 + (total - 1) % 50
            } else {
                50
            }
        );
    }
    for p in [total.div_ceil(50), usize::MAX] {
        assert!(s.search("a", &[], &[], p).cities.is_empty());
    }
    let s = fixture();
    let favorites = ["Moscow", "London", "Moscow", "unknown"].map(String::from);
    let recent = ["London", "Helsinki"].map(String::from);
    assert_eq!(
        s.search("", &favorites, &recent, 0)
            .cities
            .iter()
            .map(|r| r.city.id)
            .collect::<Vec<_>>(),
        vec!["Moscow", "London", "Helsinki"]
    );
    let s = b01_bridge::snapshot(
        b01_bridge::clock(GMT, "12:00", "2026-01-15", 0),
        GMT,
        vec![b01_bridge::clock(GMT, "12:00", "2026-01-15", 0)],
    );
    let fav = result
        .iter()
        .take(50)
        .map(|s| s.to_string())
        .collect::<Vec<_>>();
    let page = s.search("", &fav, &[], 0);
    assert_eq!(page.total, 50);
    assert_eq!(page.cities.len(), 50);
    assert!(s.search("", &fav, &[], 1).cities.is_empty());
}
#[test]
fn b02_05_offsets() {
    let s = fixture();
    for (queries, offset, id) in [
        (vec!["3", "+3", "03", "+03:00"], 180, "Moscow"),
        (vec!["0", "-0"], 0, "London"),
        (vec!["−5"], -300, "New York"),
        (vec!["+05:30"], 330, "Delhi"),
        (vec!["+05:45"], 345, "Kathmandu"),
    ] {
        for q in queries {
            let rows = all(&s, q);
            assert!(rows.iter().any(|r| r.city.id == id), "{q}");
            assert!(
                rows.iter()
                    .all(|r| r.offset == offset && r.city.zone.ends_with("Standard Time")),
                "{q}"
            );
        }
    }
}
#[test]
fn b02_06_invalid_and_extreme_offsets() {
    let mut clocks = fixture_clocks();
    clocks.push(b01_bridge::clock(
        "N. Central Asia Standard Time",
        "19:00",
        "2026-01-15",
        420,
    ));
    clocks.extend([
        b01_bridge::clock("UTC+13", "02:00", "2026-01-16", 840),
        b01_bridge::clock("UTC-11", "00:00", "2026-01-15", -720),
    ]);
    let s = b01_bridge::snapshot(
        b01_bridge::clock(GMT, "12:00", "2026-01-15", 0),
        GMT,
        clocks,
    );
    for q in [
        "+25", "+", "-", "+5:3", "+05:60", "++3", "5::30", "123", "+3.5", "-00:01",
    ] {
        let r = s.search(q, &[], &[], 0);
        assert_eq!(r.total, 0, "{q}");
        assert!(r.cities.is_empty(), "{q}");
    }
    for (q, n) in [("+14:00", 840), ("-12:00", -720)] {
        let rows = all(&s, q);
        assert!(!rows.is_empty(), "{q}");
        assert!(rows.iter().all(|r| r.offset == n), "{q}");
    }
}
#[test]
fn b02_07_season_and_date() {
    for (month, cases) in [
        (
            1,
            [
                ("New York", -300, "-5", "-4", -240),
                ("London", 0, "0", "+1", 60),
                ("gn:593116", 120, "+2", "+3", 180),
            ],
        ),
        (
            7,
            [
                ("New York", -240, "-4", "-5", -300),
                ("London", 60, "+1", "0", 0),
                ("gn:593116", 180, "+3", "+2", 120),
            ],
        ),
    ] {
        let prerequisites = cases.map(|(id, _, _, _, _)| {
            let city = crate::zones::city(id).unwrap_or_else(|error| {
                panic!("2026-{month:02}-15T12:00Z id={id}: required catalog city missing (zone unavailable): {error}")
            });
            format!("id={id} zone={}", city.zone)
        });
        let s = Windows::at(SYSTEMTIME {
            wYear: 2026,
            wMonth: month,
            wDay: 15,
            wHour: 12,
            ..Default::default()
        })
        .unwrap_or_else(|e| {
            panic!("2026-{month:02}-15T12:00Z: required Windows rules {prerequisites:?}: {e}")
        });
        let mut later_page = false;
        let mut exclusion_later_page = false;
        for (id, offset, yes, no, excluded_offset) in cases {
            let c = crate::zones::city(id).unwrap_or_else(|error| {
                panic!("2026-{month:02}-15T12:00Z id={id}: required catalog city missing (zone unavailable): {error}")
            });
            let r = all(&s, c.en);
            let row = r
                .iter()
                .find(|r| r.city.id == id)
                .unwrap_or_else(|| panic!("2026-{month:02}-15T12:00Z id={id}: missing required Windows zone {}", c.zone));
            assert_eq!(row.offset, offset, "2026-{month:02}-15T12:00Z id={id} zone={}", c.zone);
            later_page |= seasonal_filter(&s, month, id, yes, offset, true);
            exclusion_later_page |= seasonal_filter(&s, month, id, no, excluded_offset, false);
        }
        assert!(
            later_page || exclusion_later_page,
            "month {month}: no nonempty later page observed"
        );
        assert!(
            exclusion_later_page,
            "month {month}: no exclusion traversed a nonempty later page"
        );
    }
    let s = at(1, 15, 23, 30);
    let row = all(&s, "Delhi")
        .into_iter()
        .find(|r| r.city.id == "Delhi")
        .unwrap();
    let json = serde_json::to_value(row).unwrap();
    assert_eq!(json["time"], "05:00");
    assert_eq!(json["date"], "2026-01-16");
    assert_eq!(json["offset"], 330);
}
#[test]
fn b02_07_canadian_fallbacks() {
    for (id, native, fallback) in [
        (
            "Vancouver",
            "British Columbia Standard Time",
            "Yukon Standard Time",
        ),
        (
            "gn:5913490",
            "Alberta Standard Time",
            "Canada Central Standard Time",
        ),
        (
            "gn:6183235",
            "Manitoba Standard Time",
            "SA Pacific Standard Time",
        ),
    ] {
        let current = b01_bridge::clock(GMT, "12:00", "2026-01-15", 0);
        let city = crate::zones::city(id).unwrap();
        let absent = b01_bridge::snapshot(current.clone(), GMT, vec![]);
        assert!(absent.resolve(city).is_none(), "{id}");
        let with = b01_bridge::snapshot(
            current.clone(),
            GMT,
            vec![b01_bridge::clock(fallback, "12:00", "2026-01-15", 0)],
        );
        assert_eq!(with.resolve(city).unwrap().zone, fallback, "{id}");
        let both = b01_bridge::snapshot(
            current,
            GMT,
            vec![
                b01_bridge::clock(native, "12:00", "2026-01-15", 0),
                b01_bridge::clock(fallback, "12:00", "2026-01-15", 0),
            ],
        );
        assert_eq!(both.resolve(city).unwrap().zone, native, "{id}");
    }
}
