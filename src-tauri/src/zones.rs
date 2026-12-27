use serde::Serialize;
use std::{collections::HashMap, os::windows::process::CommandExt, process::Command};
use windows_sys::Win32::{
    Foundation::{FILETIME, SYSTEMTIME},
    System::{SystemInformation::GetSystemTime, Time::*},
};

use flate2::read::ZlibDecoder;
use std::{io::Read, sync::LazyLock};

#[derive(Clone, Copy, Serialize)]
pub struct City {
    pub id: &'static str,
    pub en: &'static str,
    pub ru: &'static str,
    pub zone: &'static str,
    pub country: &'static str,
    pub country_ru: &'static str,
    #[serde(skip)]
    pub code: &'static str,
    #[serde(skip)]
    aliases: &'static str,
}
struct Catalog {
    rows: Vec<City>,
    by_id: HashMap<&'static str, City>,
}
static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    let mut text = String::new();
    ZlibDecoder::new(&include_bytes!("../catalog/cities.zlib")[..])
        .read_to_string(&mut text)
        .expect("catalog");
    // One immutable, process-lifetime backing string for all borrowed fields.
    let rows: Vec<_> = text
        .leak()
        .lines()
        .map(|line| {
            let mut p = line.split('\t');
            let mut field = || p.next().expect("catalog column");
            let city = City {
                id: field(),
                en: field(),
                ru: field(),
                zone: field(),
                country: field(),
                country_ru: field(),
                code: field(),
                aliases: "",
            };
            let _population = field(); // The generator sorts by decreasing population.
            City {
                aliases: field(),
                ..city
            }
        })
        .collect();
    Catalog {
        by_id: rows.iter().map(|c| (c.id, *c)).collect(),
        rows,
    }
});
pub fn city(id: &str) -> Result<City, &'static str> {
    CATALOG.by_id.get(id).copied().ok_or("unknown")
}

#[derive(Serialize, Clone)]
pub struct Clock {
    pub zone: String,
    time: String,
    date: String,
    pub offset: i64,
}
#[derive(Serialize)]
pub struct Row {
    #[serde(flatten)]
    pub city: City,
    time: String,
    date: String,
    pub offset: i64,
}
pub struct Snapshot {
    pub current: Clock,
    system_name: String,
    clocks: HashMap<String, Clock>,
}
#[derive(Serialize)]
pub struct Results {
    current: Clock,
    system_name: String,
    pub last: Option<City>,
    pub cities: Vec<Row>,
    pub total: usize,
}

fn offset(q: &str) -> Option<i64> {
    let value = q.strip_prefix(['+', '-']).unwrap_or(q);
    let (h, m) = value.split_once(':').unwrap_or((value, "00"));
    if !(1..=2).contains(&h.len())
        || m.len() != 2
        || !h.bytes().chain(m.bytes()).all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let mins = m.parse::<i64>().ok()?;
    if mins > 59 {
        return None;
    }
    Some((h.parse::<i64>().ok()? * 60 + mins) * if q.starts_with('-') { -1 } else { 1 })
}
impl Snapshot {
    pub fn resolve(&self, mut c: City) -> Option<City> {
        if !self.clocks.contains_key(c.zone) {
            // Older Windows installations lack the Canadian permanent-offset zones.
            c.zone = match c.zone {
                "British Columbia Standard Time" => "Yukon Standard Time",
                "Alberta Standard Time" => "Canada Central Standard Time",
                "Manitoba Standard Time" => "SA Pacific Standard Time",
                _ => return None,
            };
        }
        self.clocks.contains_key(c.zone).then_some(c)
    }
    pub fn active(&self, recent: &[String]) -> Option<City> {
        recent
            .first()
            .and_then(|id| city(id).ok())
            .and_then(|c| self.resolve(c))
            .filter(|c| c.zone == self.current.zone)
    }
    pub fn search(&self, query: &str, ids: &[String], recent: &[String], page: usize) -> Results {
        let q = query
            .trim()
            .to_lowercase()
            .replace('ё', "е")
            .replace('−', "-");
        let mut grouped: [Vec<City>; 3] = Default::default();
        let last = self.active(recent);
        if q.is_empty() {
            for id in ids.iter().chain(recent) {
                if let Some(c) = city(id).ok().and_then(|c| self.resolve(c)) {
                    if !grouped[0].iter().any(|a| a.id == c.id) {
                        grouped[0].push(c)
                    }
                }
            }
        } else if q.starts_with(['+', '-']) || q.chars().all(|c| c.is_ascii_digit() || c == ':') {
            if let Some(n) = offset(&q) {
                for &c in &CATALOG.rows {
                    if let Some(c) = self.resolve(c) {
                        if self.clocks[c.zone].offset == n {
                            grouped[0].push(c)
                        }
                    }
                }
            }
        } else {
            for &c in &CATALOG.rows {
                if !c.aliases.contains(&q) {
                    continue;
                }
                let rank = c
                    .aliases
                    .split('|')
                    .map(|s| {
                        if s == q {
                            0
                        } else if s.starts_with(&q) {
                            1
                        } else {
                            2
                        }
                    })
                    .min()
                    .unwrap_or(2);
                if let Some(c) = self.resolve(c) {
                    grouped[rank].push(c)
                }
            }
        }
        let total = grouped.iter().map(Vec::len).sum();
        let cities = grouped
            .into_iter()
            .flatten()
            .skip(page.saturating_mul(50))
            .take(50)
            .map(|city| {
                let clock = &self.clocks[city.zone];
                Row {
                    city,
                    time: clock.time.clone(),
                    date: clock.date.clone(),
                    offset: clock.offset,
                }
            })
            .collect();
        Results {
            current: self.current.clone(),
            system_name: self.system_name.clone(),
            last,
            cities,
            total,
        }
    }
}
pub trait SystemZone: Send + Sync {
    fn snapshot(&self) -> Result<Snapshot, &'static str>;
    fn set(&self, id: &str) -> Result<(), &'static str>;
}
pub fn apply(os: &dyn SystemZone, id: &str) -> Result<City, &'static str> {
    let c = city(id)?;
    let before = os.snapshot()?;
    let c = before.resolve(c).ok_or("unknown")?;
    if before.current.zone != c.zone {
        let result = os.set(c.zone);
        let after = os.snapshot()?;
        result?;
        if after.current.zone != c.zone {
            return Err("mismatch");
        }
    }
    Ok(c)
}
pub struct Windows;
fn key(z: &DYNAMIC_TIME_ZONE_INFORMATION) -> String {
    String::from_utf16_lossy(
        z.TimeZoneKeyName
            .split(|&v| v == 0)
            .next()
            .unwrap_or_default(),
    )
}
fn minutes(t: &SYSTEMTIME) -> Result<i64, &'static str> {
    let mut f = FILETIME::default();
    if unsafe { SystemTimeToFileTime(t, &mut f) } == 0 {
        return Err("read");
    }
    Ok((((f.dwHighDateTime as i64) << 32) | f.dwLowDateTime as i64) / 600_000_000)
}
fn clock(z: &DYNAMIC_TIME_ZONE_INFORMATION, utc: &SYSTEMTIME) -> Result<Clock, &'static str> {
    let mut t = SYSTEMTIME::default();
    if unsafe { SystemTimeToTzSpecificLocalTimeEx(z, utc, &mut t) } == 0 {
        return Err("read");
    }
    Ok(Clock {
        zone: key(z),
        time: format!("{:02}:{:02}", t.wHour, t.wMinute),
        date: format!("{:04}-{:02}-{:02}", t.wYear, t.wMonth, t.wDay),
        offset: minutes(&t)? - minutes(utc)?,
    })
}
impl Windows {
    pub fn at(utc: SYSTEMTIME) -> Result<Snapshot, &'static str> {
        let mut z = DYNAMIC_TIME_ZONE_INFORMATION::default();
        unsafe {
            if GetDynamicTimeZoneInformation(&mut z) == u32::MAX {
                return Err("read");
            }
        }
        let current = clock(&z, &utc)?;
        let system_name =
            String::from_utf16_lossy(z.StandardName.split(|&v| v == 0).next().unwrap_or_default());
        let mut zones = HashMap::new();
        for index in 0.. {
            let status = unsafe { EnumDynamicTimeZoneInformation(index, &mut z) };
            if status == 259 {
                break;
            }
            if status != 0 {
                return Err("read");
            }
            if let Ok(value) = clock(&z, &utc) {
                zones.insert(key(&z), value);
            }
        }
        Ok(Snapshot {
            current,
            system_name,
            clocks: zones,
        })
    }
}
impl SystemZone for Windows {
    fn snapshot(&self) -> Result<Snapshot, &'static str> {
        let mut utc = SYSTEMTIME::default();
        unsafe { GetSystemTime(&mut utc) };
        Self::at(utc)
    }
    fn set(&self, id: &str) -> Result<(), &'static str> {
        let mut path = [0u16; 512];
        let len = unsafe {
            windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW(
                path.as_mut_ptr(),
                512,
            )
        } as usize;
        if len == 0 || len >= path.len() {
            return Err("write");
        }
        let exe =
            std::path::PathBuf::from(String::from_utf16_lossy(&path[..len])).join("tzutil.exe");
        let status = Command::new(exe)
            .args(["/s", id])
            .creation_flags(0x08000000)
            .status()
            .map_err(|_| "write")?;
        if status.success() {
            Ok(())
        } else {
            Err("write")
        }
    }
}
