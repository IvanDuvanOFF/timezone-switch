use crate::region;
use crate::support::{
    fixture_snapshot, fixture_snapshot_current, FakeRegion, FakeZone, RegionCall, RegionStep,
    ZoneCall, ZoneStep, FLE, GMT, LONDON_ID, MOSCOW_ID, RUSSIAN, VILNIUS_ID,
};
use crate::zones;

#[test]
fn b01_tc006_01_search_vilnius_serializes_fixed_snapshot() {
    let snapshot = fixture_snapshot();
    let results = snapshot.search("Vilnius", &[], &[], 0);
    let value = serde_json::to_value(&results).expect("search result must serialize");

    assert_eq!(value["system_name"].as_str(), Some(FLE));
    assert_eq!(value["current"]["zone"].as_str(), Some(FLE));
    assert_eq!(value["current"]["time"].as_str(), Some("14:00"));
    assert_eq!(value["current"]["date"].as_str(), Some("2026-01-15"));
    assert_eq!(value["current"]["offset"].as_i64(), Some(120));
    assert!(value["last"].is_null());
    assert_eq!(value["total"].as_u64(), Some(1));

    let cities = value["cities"].as_array().expect("cities must be an array");
    assert_eq!(cities.len(), 1);
    let row = &cities[0];
    assert_eq!(row["id"].as_str(), Some(VILNIUS_ID));
    assert_eq!(row["en"].as_str(), Some("Vilnius"));
    assert_eq!(row["zone"].as_str(), Some(FLE));
    assert_eq!(row["time"].as_str(), Some("14:00"));
    assert_eq!(row["date"].as_str(), Some("2026-01-15"));
    assert_eq!(row["offset"].as_i64(), Some(120));
}

#[test]
fn b01_tc006_02_search_path_has_zero_system_calls() {
    let zone_adapter = FakeZone::new(Vec::new());
    let region_adapter = FakeRegion::new(Vec::new());

    let snapshot = fixture_snapshot();
    let results = snapshot.search("Vilnius", &[], &[], 0);
    assert_eq!(results.total, 1);

    assert!(
        zone_adapter.calls().is_empty(),
        "search path must not call the zone adapter"
    );
    assert!(
        region_adapter.calls().is_empty(),
        "search path must not call the region adapter"
    );
    zone_adapter.assert_exhausted();
    region_adapter.assert_exhausted();
}

#[test]
fn b01_tc006_03_zone_apply_success_uses_queued_expectations() {
    let zone_adapter = FakeZone::new(vec![
        ZoneStep::snapshot_ok(fixture_snapshot()),
        ZoneStep::set_ok(GMT),
        ZoneStep::snapshot_ok(fixture_snapshot_current(
            GMT,
            GMT,
            "12:00",
            "2026-01-15",
            0,
        )),
    ]);

    let city = zones::apply(&zone_adapter, LONDON_ID).expect("zone apply should succeed");
    assert_eq!(city.id, LONDON_ID);
    assert_eq!(city.zone, GMT);
    assert_eq!(
        zone_adapter.calls(),
        vec![
            ZoneCall::Snapshot,
            ZoneCall::Set(GMT.to_string()),
            ZoneCall::Snapshot,
        ]
    );
    zone_adapter.assert_exhausted();
}

#[test]
fn b01_tc006_04_zone_apply_fail_closed_on_queued_set_error() {
    let zone_adapter = FakeZone::new(vec![
        ZoneStep::snapshot_ok(fixture_snapshot()),
        ZoneStep::set_err(GMT, "write"),
        ZoneStep::snapshot_ok(fixture_snapshot()),
    ]);

    let error = match zones::apply(&zone_adapter, LONDON_ID) {
        Ok(_) => panic!("queued set error must be propagated"),
        Err(error) => error,
    };
    assert_eq!(error, "write");
    assert_eq!(
        zone_adapter.calls(),
        vec![
            ZoneCall::Snapshot,
            ZoneCall::Set(GMT.to_string()),
            ZoneCall::Snapshot,
        ]
    );
    zone_adapter.assert_exhausted();
}

#[test]
fn b01_tc006_05_zone_apply_fail_closed_on_queued_snapshot_error() {
    let zone_adapter = FakeZone::new(vec![ZoneStep::snapshot_err("read")]);

    let error = match zones::apply(&zone_adapter, LONDON_ID) {
        Ok(_) => panic!("queued snapshot error must be propagated"),
        Err(error) => error,
    };
    assert_eq!(error, "read");
    assert_eq!(zone_adapter.calls(), vec![ZoneCall::Snapshot]);
    zone_adapter.assert_exhausted();
}

#[test]
fn b01_tc006_06_region_apply_syncs_region_using_queued_fakes() {
    let zone_adapter = FakeZone::new(vec![
        ZoneStep::snapshot_ok(fixture_snapshot()),
        ZoneStep::set_ok(RUSSIAN),
        ZoneStep::snapshot_ok(fixture_snapshot_current(
            RUSSIAN,
            RUSSIAN,
            "15:00",
            "2026-01-15",
            180,
        )),
    ]);
    let region_adapter = FakeRegion::new(vec![
        RegionStep::read_ok("US"),
        RegionStep::set_ok("RU"),
        RegionStep::read_ok("RU"),
    ]);

    let applied = region::apply(&zone_adapter, &region_adapter, MOSCOW_ID, true)
        .expect("zone and region apply should succeed");
    assert_eq!(applied.city.id, MOSCOW_ID);
    assert_eq!(applied.city.zone, RUSSIAN);
    assert_eq!(applied.region, Ok(()));
    assert_eq!(
        zone_adapter.calls(),
        vec![
            ZoneCall::Snapshot,
            ZoneCall::Set(RUSSIAN.to_string()),
            ZoneCall::Snapshot,
        ]
    );
    assert_eq!(
        region_adapter.calls(),
        vec![
            RegionCall::Read,
            RegionCall::Set("RU".to_string()),
            RegionCall::Read,
        ]
    );
    zone_adapter.assert_exhausted();
    region_adapter.assert_exhausted();
}

#[test]
fn b01_tc006_07_region_apply_skips_write_when_region_already_matches() {
    let zone_adapter = FakeZone::new(vec![
        ZoneStep::snapshot_ok(fixture_snapshot()),
        ZoneStep::set_ok(RUSSIAN),
        ZoneStep::snapshot_ok(fixture_snapshot_current(
            RUSSIAN,
            RUSSIAN,
            "15:00",
            "2026-01-15",
            180,
        )),
    ]);
    let region_adapter = FakeRegion::new(vec![RegionStep::read_ok("RU")]);

    let applied = region::apply(&zone_adapter, &region_adapter, MOSCOW_ID, true)
        .expect("zone and region apply should succeed without a region write");
    assert_eq!(applied.city.id, MOSCOW_ID);
    assert_eq!(applied.city.zone, RUSSIAN);
    assert_eq!(applied.region, Ok(()));
    assert_eq!(
        region_adapter.calls(),
        vec![RegionCall::Read]
    );
    zone_adapter.assert_exhausted();
    region_adapter.assert_exhausted();
}

#[test]
fn b01_tc006_08_region_apply_keeps_verified_zone_when_region_write_fails() {
    let zone_adapter = FakeZone::new(vec![
        ZoneStep::snapshot_ok(fixture_snapshot()),
        ZoneStep::set_ok(RUSSIAN),
        ZoneStep::snapshot_ok(fixture_snapshot_current(
            RUSSIAN,
            RUSSIAN,
            "15:00",
            "2026-01-15",
            180,
        )),
    ]);
    let region_adapter = FakeRegion::new(vec![
        RegionStep::read_ok("US"),
        RegionStep::set_err("RU", "region_write"),
    ]);

    let applied = region::apply(&zone_adapter, &region_adapter, MOSCOW_ID, true)
        .expect("verified zone must be returned even when the region write fails");
    assert_eq!(applied.city.id, MOSCOW_ID);
    assert_eq!(applied.city.zone, RUSSIAN);
    assert_eq!(applied.region, Err("region_write"));
    assert_eq!(
        zone_adapter.calls(),
        vec![
            ZoneCall::Snapshot,
            ZoneCall::Set(RUSSIAN.to_string()),
            ZoneCall::Snapshot,
        ]
    );
    assert_eq!(
        region_adapter.calls(),
        vec![RegionCall::Read, RegionCall::Set("RU".to_string())]
    );
    zone_adapter.assert_exhausted();
    region_adapter.assert_exhausted();
}
