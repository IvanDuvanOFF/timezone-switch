use windows_sys::Win32::{
    Foundation::RECT,
    UI::WindowsAndMessaging::{FindWindowW, GetWindowRect, IsWindowVisible},
};
pub type Point = (i32, i32);
pub type Bounds = (i32, i32, i32, i32);

pub fn overflow() -> Option<Bounds> {
    for name in [
        "TopLevelWindowForOverflowXamlIsland",
        "NotifyIconOverflowWindow",
    ] {
        let class: Vec<u16> = name.encode_utf16().chain([0]).collect();
        unsafe {
            let hwnd = FindWindowW(class.as_ptr(), std::ptr::null());
            let mut bounds = RECT::default();
            if !hwnd.is_null()
                && IsWindowVisible(hwnd) != 0
                && GetWindowRect(hwnd, &mut bounds) != 0
            {
                return Some((bounds.left, bounds.top, bounds.right, bounds.bottom));
            }
        }
    }
    None
}

// All rectangles use physical screen coordinates, including negative origins.
pub fn calculate(
    work: Bounds,
    screen: Bounds,
    scale: f64,
    cursor: Option<Point>,
    flyout: Option<Bounds>,
) -> Point {
    let (l, t, r, b) = work;
    let px = |n: f64| (n * scale).round() as i32;
    let (w, h, g) = (px(340.), px(440.), px(8.));
    let clamp = |(x, y): Point| (x.clamp(l, (r - w).max(l)), y.clamp(t, (b - h).max(t)));
    if let Some((x, y)) = cursor {
        return clamp((
            if x + g + w <= r { x + g } else { x - w - g },
            if y + g + h <= b { y + g } else { y - h - g },
        ));
    }
    let origin = clamp((
        if l > screen.0 { l + g } else { r - w - g },
        if t > screen.1 { t + g } else { b - h - g },
    ));
    if let Some((a, c, d, e)) = flyout {
        let overlaps = |(x, y): Point| x < d && x + w > a && y < e && y + h > c;
        if overlaps(origin) {
            for candidate in [
                (a - w - g, origin.1),
                (origin.0, c - h - g),
                (d + g, origin.1),
                (origin.0, e + g),
            ] {
                let p = clamp(candidate);
                if !overlaps(p) {
                    return p;
                }
            }
        }
    }
    origin
}
