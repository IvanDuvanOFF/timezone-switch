use crate::zones::{self, City, SystemZone};
use windows_sys::Win32::Globalization::{GetUserDefaultGeoName, SetUserGeoName};

pub trait UserRegion: Send + Sync {
    fn read(&self) -> Result<String, &'static str>;
    fn set(&self, code: &str) -> Result<(), &'static str>;
}

pub struct WindowsRegion;
impl UserRegion for WindowsRegion {
    fn read(&self) -> Result<String, &'static str> {
        let mut name = [0u16; 16];
        if unsafe { GetUserDefaultGeoName(name.as_mut_ptr(), name.len() as i32) } <= 0 {
            return Err("region_read");
        }
        let end = name.iter().position(|&x| x == 0).ok_or("region_read")?;
        String::from_utf16(&name[..end]).map_err(|_| "region_read")
    }
    fn set(&self, code: &str) -> Result<(), &'static str> {
        let wide: Vec<_> = code.encode_utf16().chain([0]).collect();
        if unsafe { SetUserGeoName(wide.as_ptr()) } == 0 {
            return Err(match std::io::Error::last_os_error().raw_os_error() {
                Some(87) => "region_unsupported",
                _ => "region_write",
            });
        }
        Ok(())
    }
}
fn synchronize(region: &dyn UserRegion, code: &str) -> Result<(), &'static str> {
    if code.len() != 2 || !code.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err("region_unsupported");
    }
    if region.read()?.eq_ignore_ascii_case(code) {
        return Ok(());
    }
    region.set(code)?;
    if !region.read()?.eq_ignore_ascii_case(code) {
        return Err("region_mismatch");
    }
    Ok(())
}

// The outer result confirms the time zone. Region errors never undo a verified zone.
pub struct Applied {
    pub city: City,
    pub region: Result<(), &'static str>,
}
pub fn apply(
    zone: &dyn SystemZone,
    region: &dyn UserRegion,
    id: &str,
    sync: bool,
) -> Result<Applied, &'static str> {
    let city = zones::apply(zone, id)?;
    let region = if sync {
        synchronize(region, city.code)
    } else {
        Ok(())
    };
    Ok(Applied { city, region })
}
