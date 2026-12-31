mod zones {
    include!("../src/zones.rs");

    pub mod b01_bridge {
        use super::{Clock, Snapshot};
        use std::collections::HashMap;

        pub fn clock(zone: &str, time: &str, date: &str, offset: i64) -> Clock {
            Clock {
                zone: zone.to_string(),
                time: time.to_string(),
                date: date.to_string(),
                offset,
            }
        }

        pub fn snapshot(current: Clock, system_name: &str, clocks: Vec<Clock>) -> Snapshot {
            let clocks = clocks
                .into_iter()
                .map(|clock| (clock.zone.clone(), clock))
                .collect::<HashMap<_, _>>();
            Snapshot {
                current,
                system_name: system_name.to_string(),
                clocks,
            }
        }
    }
}

mod region {
    include!("../src/region.rs");

    pub mod b01_bridge {
        #[allow(dead_code)]
        pub fn synchronize(region: &dyn super::UserRegion, code: &str) -> Result<(), &'static str> {
            super::synchronize(region, code)
        }
    }
}

#[path = "regression/harness.rs"]
mod harness;
#[path = "regression/support.rs"]
mod support;

#[path = "regression/search.rs"]
mod search;

#[path = "regression/adapters.rs"]
mod adapters;

#[path = "regression/data_geometry.rs"]
mod data_geometry;
#[path = "../src/orchestration.rs"]
mod orchestration;
#[path = "regression/orchestration.rs"]
mod orchestration_tests;
#[path = "../src/position.rs"]
mod position;
#[path = "../src/preferences.rs"]
mod preferences;
