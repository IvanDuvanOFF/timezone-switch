#![allow(dead_code)]

use std::collections::VecDeque;
use std::sync::Mutex;

use crate::region::UserRegion;
use crate::zones::{b01_bridge, Clock, Snapshot, SystemZone};

pub const FLE: &str = "FLE Standard Time";
pub const GTB: &str = "GTB Standard Time";
pub const GMT: &str = "GMT Standard Time";
pub const RUSSIAN: &str = "Russian Standard Time";
pub const INDIA: &str = "India Standard Time";
pub const NEPAL: &str = "Nepal Standard Time";
pub const EASTERN: &str = "Eastern Standard Time";

pub const NARVA_ID: &str = "gn:590031";
pub const HELSINKI_ID: &str = "Helsinki";
pub const VILNIUS_ID: &str = "gn:593116";
pub const ATHENS_ID: &str = "Athens";
pub const LONDON_ID: &str = "London";
pub const MOSCOW_ID: &str = "Moscow";
pub const DELHI_ID: &str = "Delhi";
pub const KATHMANDU_ID: &str = "Kathmandu";
pub const NEW_YORK_ID: &str = "New York";

pub fn fixture_clocks() -> Vec<Clock> {
    let date = "2026-01-15";
    vec![
        b01_bridge::clock(FLE, "14:00", date, 120),
        b01_bridge::clock(GTB, "14:00", date, 120),
        b01_bridge::clock(GMT, "12:00", date, 0),
        b01_bridge::clock(RUSSIAN, "15:00", date, 180),
        b01_bridge::clock(INDIA, "17:30", date, 330),
        b01_bridge::clock(NEPAL, "17:45", date, 345),
        b01_bridge::clock(EASTERN, "07:00", date, -300),
    ]
}

pub fn fixture_snapshot() -> Snapshot {
    fixture_snapshot_current(FLE, FLE, "14:00", "2026-01-15", 120)
}

pub fn fixture_snapshot_current(
    zone: &str,
    system_name: &str,
    time: &str,
    date: &str,
    offset: i64,
) -> Snapshot {
    let current = b01_bridge::clock(zone, time, date, offset);
    b01_bridge::snapshot(current, system_name, fixture_clocks())
}

pub enum ZoneStep {
    Snapshot(Result<Snapshot, &'static str>),
    Set {
        zone: &'static str,
        result: Result<(), &'static str>,
    },
}

impl ZoneStep {
    pub fn snapshot_ok(snapshot: Snapshot) -> Self {
        Self::Snapshot(Ok(snapshot))
    }

    pub fn snapshot_err(error: &'static str) -> Self {
        Self::Snapshot(Err(error))
    }

    pub fn set_ok(zone: &'static str) -> Self {
        Self::Set {
            zone,
            result: Ok(()),
        }
    }

    pub fn set_err(zone: &'static str, error: &'static str) -> Self {
        Self::Set {
            zone,
            result: Err(error),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ZoneCall {
    Snapshot,
    Set(String),
}

struct FakeZoneState {
    steps: VecDeque<ZoneStep>,
    calls: Vec<ZoneCall>,
}

pub struct FakeZone {
    state: Mutex<FakeZoneState>,
}

impl FakeZone {
    pub fn new(steps: Vec<ZoneStep>) -> Self {
        Self {
            state: Mutex::new(FakeZoneState {
                steps: steps.into(),
                calls: Vec::new(),
            }),
        }
    }

    pub fn calls(&self) -> Vec<ZoneCall> {
        self.state
            .lock()
            .expect("FakeZone state poisoned")
            .calls
            .clone()
    }

    pub fn assert_exhausted(&self) {
        let state = self.state.lock().expect("FakeZone state poisoned");
        assert!(
            state.steps.is_empty(),
            "FakeZone: {} queued step(s) were not consumed",
            state.steps.len()
        );
    }
}

impl SystemZone for FakeZone {
    fn snapshot(&self) -> Result<Snapshot, &'static str> {
        let mut state = self.state.lock().expect("FakeZone state poisoned");
        state.calls.push(ZoneCall::Snapshot);
        let step = match state.steps.pop_front() {
            Some(step) => step,
            None => panic!("FakeZone: unexpected snapshot read; no expectation queued"),
        };
        match step {
            ZoneStep::Snapshot(result) => result,
            ZoneStep::Set { zone, .. } => {
                panic!("FakeZone: unexpectedly called snapshot; next expected operation was set '{zone}'")
            }
        }
    }

    fn set(&self, id: &str) -> Result<(), &'static str> {
        let mut state = self.state.lock().expect("FakeZone state poisoned");
        state.calls.push(ZoneCall::Set(id.to_string()));
        let step = match state.steps.pop_front() {
            Some(step) => step,
            None => panic!("FakeZone: unexpected write to '{id}'; no expectation queued"),
        };
        match step {
            ZoneStep::Set { zone, result } => {
                assert_eq!(
                    zone, id,
                    "FakeZone: unexpected write to '{id}'; expected write to '{zone}'"
                );
                result
            }
            ZoneStep::Snapshot(_) => {
                panic!("FakeZone: unexpected write to '{id}'; next expected operation was a snapshot read")
            }
        }
    }
}

pub enum RegionStep {
    Read(Result<String, &'static str>),
    Set {
        code: &'static str,
        result: Result<(), &'static str>,
    },
}

impl RegionStep {
    pub fn read_ok(code: &str) -> Self {
        Self::Read(Ok(code.to_string()))
    }

    pub fn read_err(error: &'static str) -> Self {
        Self::Read(Err(error))
    }

    pub fn set_ok(code: &'static str) -> Self {
        Self::Set {
            code,
            result: Ok(()),
        }
    }

    pub fn set_err(code: &'static str, error: &'static str) -> Self {
        Self::Set {
            code,
            result: Err(error),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegionCall {
    Read,
    Set(String),
}

struct FakeRegionState {
    steps: VecDeque<RegionStep>,
    calls: Vec<RegionCall>,
}

pub struct FakeRegion {
    state: Mutex<FakeRegionState>,
}

impl FakeRegion {
    pub fn new(steps: Vec<RegionStep>) -> Self {
        Self {
            state: Mutex::new(FakeRegionState {
                steps: steps.into(),
                calls: Vec::new(),
            }),
        }
    }

    pub fn calls(&self) -> Vec<RegionCall> {
        self.state
            .lock()
            .expect("FakeRegion state poisoned")
            .calls
            .clone()
    }

    pub fn assert_exhausted(&self) {
        let state = self.state.lock().expect("FakeRegion state poisoned");
        assert!(
            state.steps.is_empty(),
            "FakeRegion: {} queued step(s) were not consumed",
            state.steps.len()
        );
    }
}

impl UserRegion for FakeRegion {
    fn read(&self) -> Result<String, &'static str> {
        let mut state = self.state.lock().expect("FakeRegion state poisoned");
        state.calls.push(RegionCall::Read);
        let step = match state.steps.pop_front() {
            Some(step) => step,
            None => panic!("FakeRegion: unexpected read; no expectation queued"),
        };
        match step {
            RegionStep::Read(result) => result,
            RegionStep::Set { code, .. } => {
                panic!("FakeRegion: unexpectedly called read; next expected operation was set '{code}'")
            }
        }
    }

    fn set(&self, code: &str) -> Result<(), &'static str> {
        let mut state = self.state.lock().expect("FakeRegion state poisoned");
        state.calls.push(RegionCall::Set(code.to_string()));
        let step = match state.steps.pop_front() {
            Some(step) => step,
            None => panic!("FakeRegion: unexpected write to region code '{code}'; no expectation queued"),
        };
        match step {
            RegionStep::Set {
                code: expected,
                result,
            } => {
                assert_eq!(
                    expected, code,
                    "FakeRegion: unexpected write to region code '{code}'; expected '{expected}'"
                );
                result
            }
            RegionStep::Read(_) => {
                panic!("FakeRegion: unexpected write to region code '{code}'; next expected operation was a read")
            }
        }
    }
}
