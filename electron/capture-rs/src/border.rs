//! White glow around the controlled monitor: four thin layered windows, click-through, never focused and excluded
//! from screen capture (the controller does not see them). Static on purpose: the previous version was a transparent
//! full-screen browser window with an endless animation, which kept the compositor and WGC at ~180 updates/s and
//! starved the capture until the remote picture froze.
use std::{
    mem::size_of,
    ptr::null_mut,
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    thread,
};
use windows::Win32::{
    Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM},
    Graphics::Gdi::{
        AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BLACK_BRUSH, GetStockObject, HBRUSH, BITMAPINFOHEADER, BLENDFUNCTION, CreateCompatibleDC, CreateDIBSection,
        DIB_RGB_COLORS, DeleteDC, DeleteObject, SelectObject,
    },
    System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentThreadId},
    UI::WindowsAndMessaging::*,
};
use windows::core::{Result, w};

pub type Rect = (i32, i32, i32, i32);

const THICK: i32 = 16;
const EDGE: i32 = 3;
const UPDATE: u32 = WM_APP + 1;

static THREAD: AtomicU32 = AtomicU32::new(0);
static TARGET: Mutex<Option<Rect>> = Mutex::new(None);
static COVER: AtomicBool = AtomicBool::new(false);

/// Black over every monitor for whoever is at the PC. Same recipe as the border: click-through and excluded from
/// capture, so the controller sees and uses the desktop below it.
pub fn cover(on: bool) {
    COVER.store(on, Ordering::Release);
    refresh(on);
}

/// Shows the border around `rect` (physical pixels: x, y, width, height) or hides it.
pub fn set(rect: Option<Rect>) {
    *TARGET.lock().unwrap() = rect;
    refresh(rect.is_some());
}

fn refresh(needed: bool) {
    let id = THREAD.load(Ordering::Acquire);
    if id != 0 {
        unsafe {
            let _ = PostThreadMessageW(id, UPDATE, WPARAM(0), LPARAM(0));
        }
    } else if needed {
        let (ready, wait) = std::sync::mpsc::channel();
        thread::spawn(move || run(ready));
        let _ = wait.recv();
    }
}

fn run(ready: std::sync::mpsc::Sender<()>) {
    let mut msg = MSG::default();
    unsafe {
        // Creates this thread's message queue before anyone posts to it.
        let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
        THREAD.store(GetCurrentThreadId(), Ordering::Release);
        let _ = ready.send(());
        let mut strips = Vec::new();
        show(&mut strips);
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            if msg.message == UPDATE {
                show(&mut strips);
            } else {
                DispatchMessageW(&msg);
            }
        }
    }
}

unsafe fn show(strips: &mut Vec<HWND>) {
    for hwnd in strips.drain(..) {
        let _ = unsafe { DestroyWindow(hwnd) };
    }
    if COVER.load(Ordering::Acquire) {
        match unsafe { blackout() } {
            Ok(hwnd) => strips.push(hwnd),
            Err(err) => eprintln!("[visor-input] tela privada: {err}"),
        }
    }
    let Some(screen @ (x, y, w, h)) = *TARGET.lock().unwrap() else {
        return;
    };
    if w <= THICK * 2 || h <= THICK * 2 {
        return;
    }
    for strip in [
        (x, y, w, THICK),
        (x, y + h - THICK, w, THICK),
        (x, y + THICK, THICK, h - THICK * 2),
        (x + w - THICK, y + THICK, THICK, h - THICK * 2),
    ] {
        match unsafe { create(strip, screen) } {
            Ok(hwnd) => strips.push(hwnd),
            Err(err) => eprintln!("[visor-input] borda: {err}"),
        }
    }
}

unsafe fn blackout() -> Result<HWND> {
    unsafe {
        let instance = GetModuleHandleW(None)?.into();
        let class = WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: instance,
            lpszClassName: w!("VisorCover"),
            hbrBackground: HBRUSH(GetStockObject(BLACK_BRUSH).0),
            ..Default::default()
        };
        RegisterClassW(&class);
        let hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            w!("VisorCover"),
            w!("Visor tela privada"),
            WS_POPUP,
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
            None,
            None,
            Some(instance),
            None,
        )?;
        let ready = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA).and_then(|_| SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE));
        if let Err(err) = ready {
            // Without the exclusion the controller would see black too.
            let _ = DestroyWindow(hwnd);
            return Err(err);
        }
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        Ok(hwnd)
    }
}

/// Opacity by distance to the monitor's edge: a solid line fading into a glow.
fn alpha(distance: i32) -> u32 {
    if distance < EDGE {
        return 215;
    }
    let t = 1.0 - (distance - EDGE) as f32 / (THICK - EDGE) as f32;
    (110.0 * t * t) as u32
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

unsafe fn create((x, y, w, h): Rect, (sx, sy, sw, sh): Rect) -> Result<HWND> {
    unsafe {
        let instance = GetModuleHandleW(None)?.into();
        let class = WNDCLASSW { lpfnWndProc: Some(proc), hInstance: instance, lpszClassName: w!("VisorBorder"), ..Default::default() };
        RegisterClassW(&class); // fails harmlessly after the first time
        let hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            w!("VisorBorder"),
            w!("Visor borda"),
            WS_POPUP,
            x,
            y,
            w,
            h,
            None,
            None,
            Some(instance),
            None,
        )?;
        // Never shown to the controller: without the exclusion there is no border at all.
        if let Err(err) = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) {
            let _ = DestroyWindow(hwnd);
            return Err(err);
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        let dc = CreateCompatibleDC(None);
        let mut bits = null_mut();
        let bitmap = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0)?;
        let pixels = std::slice::from_raw_parts_mut(bits.cast::<u32>(), (w * h) as usize);
        for (i, pixel) in pixels.iter_mut().enumerate() {
            let (px, py) = (x - sx + i as i32 % w, y - sy + i as i32 / w);
            let a = alpha(px.min(py).min(sw - 1 - px).min(sh - 1 - py));
            *pixel = a << 24 | a << 16 | a << 8 | a; // premultiplied white
        }
        let old = SelectObject(dc, bitmap.into());
        let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8, ..Default::default() };
        let drawn = UpdateLayeredWindow(
            hwnd,
            None,
            Some(&POINT { x, y }),
            Some(&SIZE { cx: w, cy: h }),
            Some(dc),
            Some(&POINT::default()),
            COLORREF(0),
            Some(&blend),
            ULW_ALPHA,
        );
        SelectObject(dc, old);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(dc);
        if let Err(err) = drawn {
            let _ = DestroyWindow(hwnd);
            return Err(err);
        }
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        Ok(hwnd)
    }
}
