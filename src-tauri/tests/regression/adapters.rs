use crate::region::{self, UserRegion};
use crate::support::*;
use crate::zones::{self, Snapshot, SystemZone};
use std::sync::Mutex;

struct TracedZone<'a> {
    fake: FakeZone,
    log: &'a Mutex<Vec<String>>,
}
impl SystemZone for TracedZone<'_> {
    fn snapshot(&self) -> Result<Snapshot, &'static str> {
        self.log.lock().unwrap().push("ZR".into());
        self.fake.snapshot()
    }
    fn set(&self, id: &str) -> Result<(), &'static str> {
        self.log.lock().unwrap().push(format!("ZW:{id}"));
        self.fake.set(id)
    }
}
struct TracedRegion<'a> {
    fake: FakeRegion,
    log: &'a Mutex<Vec<String>>,
}
impl UserRegion for TracedRegion<'_> {
    fn read(&self) -> Result<String, &'static str> {
        self.log.lock().unwrap().push("RR".into());
        self.fake.read()
    }
    fn set(&self, id: &str) -> Result<(), &'static str> {
        self.log.lock().unwrap().push(format!("RW:{id}"));
        self.fake.set(id)
    }
}
fn snap(zone: &str) -> Snapshot {
    fixture_snapshot_current(zone, zone, "12:00", "2026-01-15", 0)
}
fn trace(log: &Mutex<Vec<String>>) -> Vec<String> {
    log.lock().unwrap().clone()
}
fn z<'a>(l: &'a Mutex<Vec<String>>, steps: Vec<ZoneStep>) -> TracedZone<'a> {
    TracedZone {
        fake: FakeZone::new(steps),
        log: l,
    }
}
fn r<'a>(l: &'a Mutex<Vec<String>>, steps: Vec<RegionStep>) -> TracedRegion<'a> {
    TracedRegion {
        fake: FakeRegion::new(steps),
        log: l,
    }
}
#[test]
fn b03_01_same_zone_distinct_regions() {
    let l = Mutex::new(vec![]);
    let z = z(
        &l,
        (0..4).map(|_| ZoneStep::snapshot_ok(snap(FLE))).collect(),
    );
    let mut rs = vec![];
    for (before, after) in [("GB", "EE"), ("EE", "FI"), ("FI", "LT"), ("LT", "EE")] {
        rs.extend([
            RegionStep::read_ok(before),
            RegionStep::set_ok(after),
            RegionStep::read_ok(after),
        ]);
    }
    let r = r(&l, rs);
    for id in [NARVA_ID, HELSINKI_ID, VILNIUS_ID, NARVA_ID] {
        let a = region::apply(&z, &r, id, true).unwrap();
        assert_eq!(a.city.id, id);
        assert_eq!(a.region, Ok(()));
    }
    assert_eq!(
        trace(&l),
        [
            "ZR", "RR", "RW:EE", "RR", "ZR", "RR", "RW:FI", "RR", "ZR", "RR", "RW:LT", "RR", "ZR",
            "RR", "RW:EE", "RR"
        ]
    );
    z.fake.assert_exhausted();
    r.fake.assert_exhausted();
}
#[test]
fn b03_02_repeat_repairs_region() {
    let l = Mutex::new(vec![]);
    let z = z(
        &l,
        (0..3).map(|_| ZoneStep::snapshot_ok(snap(FLE))).collect(),
    );
    let r = r(
        &l,
        vec![
            RegionStep::read_ok("EE"),
            RegionStep::read_ok("FI"),
            RegionStep::set_ok("EE"),
            RegionStep::read_ok("EE"),
            RegionStep::read_ok("ee"),
        ],
    );
    for _ in 0..3 {
        assert_eq!(
            region::apply(&z, &r, NARVA_ID, true).unwrap().region,
            Ok(())
        );
    }
    assert_eq!(
        trace(&l),
        ["ZR", "RR", "ZR", "RR", "RW:EE", "RR", "ZR", "RR"]
    );
    z.fake.assert_exhausted();
    r.fake.assert_exhausted();
}
#[test]
fn b03_03_zone_then_region_and_disabled() {
    for sync in [true, false] {
        let l = Mutex::new(vec![]);
        let z = z(
            &l,
            vec![
                ZoneStep::snapshot_ok(snap(GMT)),
                ZoneStep::set_ok(FLE),
                ZoneStep::snapshot_ok(snap(FLE)),
            ],
        );
        let r = r(
            &l,
            if sync {
                vec![
                    RegionStep::read_ok("GB"),
                    RegionStep::set_ok("FI"),
                    RegionStep::read_ok("FI"),
                ]
            } else {
                vec![]
            },
        );
        let a = region::apply(&z, &r, HELSINKI_ID, sync).unwrap();
        assert_eq!(a.city.id, HELSINKI_ID);
        assert_eq!(a.region, Ok(()));
        let mut expected = vec!["ZR", "ZW:FLE Standard Time", "ZR"];
        if sync {
            expected.extend(["RR", "RW:FI", "RR"]);
        }
        assert_eq!(trace(&l), expected);
        z.fake.assert_exhausted();
        r.fake.assert_exhausted();
    }
}
#[test]
fn b03_04_zone_failures() {
    for (id, steps, error, expected) in [
        ("not-a-city-006", vec![], "unknown", vec![]),
        (
            HELSINKI_ID,
            vec![ZoneStep::snapshot_err("read")],
            "read",
            vec!["ZR"],
        ),
        (
            HELSINKI_ID,
            vec![ZoneStep::snapshot_ok(crate::zones::b01_bridge::snapshot(
                crate::zones::b01_bridge::clock(GMT, "12:00", "2026-01-15", 0),
                GMT,
                vec![],
            ))],
            "unknown",
            vec!["ZR"],
        ),
        (
            HELSINKI_ID,
            vec![
                ZoneStep::snapshot_ok(snap(GMT)),
                ZoneStep::set_err(FLE, "write"),
                ZoneStep::snapshot_ok(snap(GMT)),
            ],
            "write",
            vec!["ZR", "ZW:FLE Standard Time", "ZR"],
        ),
        (
            HELSINKI_ID,
            vec![
                ZoneStep::snapshot_ok(snap(GMT)),
                ZoneStep::set_ok(FLE),
                ZoneStep::snapshot_ok(snap(GMT)),
            ],
            "mismatch",
            vec!["ZR", "ZW:FLE Standard Time", "ZR"],
        ),
    ] {
        let l = Mutex::new(vec![]);
        let z = z(&l, steps);
        let r = r(&l, vec![]);
        assert_eq!(
            region::apply(&z, &r, id, true).err(),
            Some(error),
            "{error}"
        );
        assert_eq!(trace(&l), expected);
        z.fake.assert_exhausted();
        r.fake.assert_exhausted();
    }
}
#[test]
fn b03_05_readback_error_precedence() {
    for set in [ZoneStep::set_ok(FLE), ZoneStep::set_err(FLE, "write")] {
        let l = Mutex::new(vec![]);
        let z = z(
            &l,
            vec![
                ZoneStep::snapshot_ok(snap(GMT)),
                set,
                ZoneStep::snapshot_err("read"),
            ],
        );
        let r = r(&l, vec![]);
        assert_eq!(region::apply(&z, &r, HELSINKI_ID, true).err(), Some("read"));
        assert_eq!(trace(&l), ["ZR", "ZW:FLE Standard Time", "ZR"]);
        z.fake.assert_exhausted();
        r.fake.assert_exhausted();
    }
}
#[test]
fn b03_06_region_errors() {
    for (steps, error, expected) in [
        (
            vec![RegionStep::read_err("region_read")],
            "region_read",
            vec!["ZR", "RR"],
        ),
        (
            vec![
                RegionStep::read_ok("GB"),
                RegionStep::set_err("FI", "region_write"),
            ],
            "region_write",
            vec!["ZR", "RR", "RW:FI"],
        ),
        (
            vec![
                RegionStep::read_ok("GB"),
                RegionStep::set_err("FI", "region_unsupported"),
            ],
            "region_unsupported",
            vec!["ZR", "RR", "RW:FI"],
        ),
        (
            vec![
                RegionStep::read_ok("GB"),
                RegionStep::set_ok("FI"),
                RegionStep::read_ok("GB"),
            ],
            "region_mismatch",
            vec!["ZR", "RR", "RW:FI", "RR"],
        ),
        (
            vec![
                RegionStep::read_ok("GB"),
                RegionStep::set_ok("FI"),
                RegionStep::read_err("region_read"),
            ],
            "region_read",
            vec!["ZR", "RR", "RW:FI", "RR"],
        ),
    ] {
        let l = Mutex::new(vec![]);
        let z = z(&l, vec![ZoneStep::snapshot_ok(snap(FLE))]);
        let r = r(&l, steps);
        let a = region::apply(&z, &r, HELSINKI_ID, true).unwrap();
        assert_eq!(a.city.id, HELSINKI_ID);
        assert_eq!(a.region, Err(error));
        assert_eq!(trace(&l), expected);
        z.fake.assert_exhausted();
        r.fake.assert_exhausted();
    }
}
#[test]
fn b03_07_validate_codes_and_eh() {
    for code in ["", "E", "EST", "ee", "E1"] {
        let l = Mutex::new(vec![]);
        let r = r(&l, vec![]);
        assert_eq!(
            region::b01_bridge::synchronize(&r, code),
            Err("region_unsupported"),
            "{code}"
        );
        assert!(trace(&l).is_empty());
    }
    let l = Mutex::new(vec![]);
    let lower = r(&l, vec![RegionStep::read_ok("ee")]);
    assert_eq!(region::b01_bridge::synchronize(&lower, "EE"), Ok(()));
    assert_eq!(trace(&l), ["RR"]);
    let city = zones::city("gn:2462881").unwrap();
    assert_eq!(city.code, "EH");
    let l = Mutex::new(vec![]);
    let current = zones::b01_bridge::clock(city.zone, "12:00", "2026-01-15", 0);
    let z = z(
        &l,
        vec![ZoneStep::snapshot_ok(zones::b01_bridge::snapshot(
            current.clone(),
            city.zone,
            vec![current],
        ))],
    );
    let r = r(
        &l,
        vec![
            RegionStep::read_ok("GB"),
            RegionStep::set_err("EH", "region_unsupported"),
        ],
    );
    let a = region::apply(&z, &r, city.id, true).unwrap();
    assert_eq!(a.city.id, city.id);
    assert_eq!(a.region, Err("region_unsupported"));
    assert_eq!(trace(&l), ["ZR", "RR", "RW:EH"]);
    z.fake.assert_exhausted();
    r.fake.assert_exhausted();
}
#[test]
fn b03_08_retry_partial_success() {
    let l = Mutex::new(vec![]);
    let z = z(
        &l,
        vec![
            ZoneStep::snapshot_ok(snap(GMT)),
            ZoneStep::set_ok(FLE),
            ZoneStep::snapshot_ok(snap(FLE)),
            ZoneStep::snapshot_ok(snap(FLE)),
            ZoneStep::snapshot_ok(snap(FLE)),
        ],
    );
    let r = r(
        &l,
        vec![
            RegionStep::read_ok("GB"),
            RegionStep::set_err("FI", "region_write"),
            RegionStep::read_ok("GB"),
            RegionStep::set_ok("FI"),
            RegionStep::read_ok("FI"),
            RegionStep::read_ok("FI"),
        ],
    );
    assert_eq!(
        region::apply(&z, &r, HELSINKI_ID, true).unwrap().region,
        Err("region_write")
    );
    for _ in 0..2 {
        assert_eq!(
            region::apply(&z, &r, HELSINKI_ID, true).unwrap().region,
            Ok(())
        );
    }
    assert_eq!(
        trace(&l),
        [
            "ZR",
            "ZW:FLE Standard Time",
            "ZR",
            "RR",
            "RW:FI",
            "ZR",
            "RR",
            "RW:FI",
            "RR",
            "ZR",
            "RR"
        ]
    );
    z.fake.assert_exhausted();
    r.fake.assert_exhausted();
}
