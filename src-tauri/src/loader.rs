//! GNU WebView2 bindings normally import the SDK DLL by basename. Resolve the
//! two required SDK entry points locally instead. MSVC links the SDK statically.
use std::{
    ffi::c_void,
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt},
    sync::OnceLock,
};
use windows_sys::Win32::System::LibraryLoader::{
    GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32,
};

type Create = unsafe extern "system" fn(*const u16, *const u16, *mut c_void, *mut c_void) -> i32;
type Version = unsafe extern "system" fn(*const u16, *mut *mut u16) -> i32;
static SDK: OnceLock<(Create, Version)> = OnceLock::new();
const BYTES: &[u8] = include_bytes!("../runtime/WebView2Loader.dll");

pub fn init() -> std::io::Result<()> {
    let base = if crate::smoke() {
        std::env::temp_dir()
    } else {
        std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .ok_or(std::io::ErrorKind::NotFound)?
    };
    let dir = base
        .join("local.timezone.switcher")
        .join("loader-86545b66cdb0603b");
    fs::create_dir_all(&dir)?;
    let path = dir.canonicalize()?.join("WebView2Loader.dll");
    if !path.exists() {
        let temp = dir.join(format!("{}.tmp", std::process::id()));
        let mut out = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)?;
        out.write_all(BYTES)?;
        drop(out);
        if let Err(e) = fs::rename(temp, &path) {
            if !path.exists() {
                return Err(e);
            }
        }
    }
    // No write/delete sharing while validating and loading. Never overwrite or
    // load an existing file that differs from the exact packaged SDK image.
    let file = OpenOptions::new().read(true).share_mode(1).open(&path)?;
    let mut data = Vec::new();
    (&file)
        .take(BYTES.len() as u64 + 1)
        .read_to_end(&mut data)?;
    if data != BYTES {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    unsafe {
        let lib = LoadLibraryExW(
            wide.as_ptr(),
            std::ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_SYSTEM32,
        );
        if lib.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let create = GetProcAddress(
            lib,
            c"CreateCoreWebView2EnvironmentWithOptions".as_ptr().cast(),
        )
        .ok_or(std::io::ErrorKind::NotFound)?;
        let version = GetProcAddress(
            lib,
            c"GetAvailableCoreWebView2BrowserVersionString"
                .as_ptr()
                .cast(),
        )
        .ok_or(std::io::ErrorKind::NotFound)?;
        let _ = SDK.set((
            std::mem::transmute::<_, Create>(create),
            std::mem::transmute::<_, Version>(version),
        ));
    }
    Ok(())
}

#[no_mangle]
pub unsafe extern "system" fn CreateCoreWebView2EnvironmentWithOptions(
    a: *const u16,
    b: *const u16,
    c: *mut c_void,
    d: *mut c_void,
) -> i32 {
    (SDK.get().unwrap().0)(a, b, c, d)
}
#[no_mangle]
pub unsafe extern "system" fn GetAvailableCoreWebView2BrowserVersionString(
    a: *const u16,
    b: *mut *mut u16,
) -> i32 {
    (SDK.get().unwrap().1)(a, b)
}
