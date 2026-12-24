//! `visor-service agent`: runs as SYSTEM in the user's session, on whatever desktop has the input. That includes the
//! ones ordinary programs cannot touch: the UAC prompt and the lock screen (desktop "Winlogon").
//! stdin: one command per line (already decrypted by the service). stdout: messages as length (u32) + bytes:
//!   [1] width (u16) height (u16) JPEG    picture of the protected screen, only when it changes
//!   [2] "secure" | "normal"              which desktop has the input
use crate::input::{self, State};
use std::{
    hash::{DefaultHasher, Hash, Hasher},
    io::{self, BufRead, Write},
    mem::size_of,
    sync::mpsc::{RecvTimeoutError, channel},
    thread,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{E_FAIL, GENERIC_ALL, HANDLE},
    Graphics::Gdi::*,
    System::StationsAndDesktops::*,
    UI::{HiDpi::*, WindowsAndMessaging::*},
};
use windows::core::Result;

const EVERY: Duration = Duration::from_millis(120);
const MAX_WIDTH: i32 = 1280;
const MAX_BYTES: usize = 180_000; // one DataChannel message

struct Desk {
    now: Option<HDESK>,
    secure: bool,
    rect: (i32, i32, i32, i32), // controlled monitor on the normal desktop
    held: State,
}

fn say(kind: u8, data: &[u8]) -> bool {
    let mut out = io::stdout().lock();
    let len = (data.len() as u32 + 1).to_le_bytes();
    out.write_all(&len).and_then(|_| out.write_all(&[kind])).and_then(|_| out.write_all(data)).and_then(|_| out.flush()).is_ok()
}

unsafe fn name_of(desk: HDESK) -> String {
    let mut buf = [0u16; 64];
    let mut len = 0u32;
    let ok = unsafe { GetUserObjectInformationW(HANDLE(desk.0), UOI_NAME, Some(buf.as_mut_ptr().cast()), size_of_val(&buf) as u32, Some(&mut len)) };
    if ok.is_err() {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..(len as usize / 2).saturating_sub(1)])
}

impl Desk {
    /// Follows the input to the desktop it is on. True when it changed.
    fn follow(&mut self) -> bool {
        unsafe {
            // Mid-switch there may be no input desktop for a moment: stay where we are.
            let Ok(desk) = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_ACCESS_FLAGS(GENERIC_ALL.0)) else { return false };
            if self.now.is_some_and(|now| name_of(now) == name_of(desk)) {
                let _ = CloseDesktop(desk);
                return false;
            }
            input::release(&mut self.held);
            if SetThreadDesktop(desk).is_err() {
                let _ = CloseDesktop(desk);
                return false;
            }
            if let Some(old) = self.now.replace(desk) {
                let _ = CloseDesktop(old);
            }
            self.secure = !name_of(desk).eq_ignore_ascii_case("default");
            true
        }
    }

    fn area(&self) -> (i32, i32, i32, i32) {
        // Windows shows the prompt and the password field on the main monitor.
        if self.secure || self.rect.2 <= 0 { unsafe { (0, 0, GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) } } else { self.rect }
    }

    fn run(&mut self, line: &str) {
        let (cmd, rest) = line.split_once(' ').unwrap_or((line, ""));
        let n: Vec<f64> = rest.split(' ').filter_map(|p| p.parse().ok()).filter(|v: &f64| v.is_finite()).collect();
        let int = |i: usize, limit: i32| n.get(i).map_or(0, |v| (*v as i32).clamp(-limit, limit));
        match cmd {
            "pos" if n.len() == 2 => {
                let (x, y, w, h) = self.area();
                let at = |v: f64, size: i32| (v.clamp(0.0, 1.0) * (size - 1) as f64).round() as i32;
                unsafe {
                    let _ = SetCursorPos(x + at(n[0], w), y + at(n[1], h));
                }
                input::move_by(0, 0);
            }
            "btn" if n.len() == 2 => input::button(&mut self.held, int(0, 4) as u8, n[1] == 1.0),
            "wheel" => input::wheel(int(0, 2400), int(1, 2400)),
            "key" if n.len() == 2 => input::key(&mut self.held, int(0, 0xFE) as u16, n[1] == 1.0),
            "text" => input::text(rest),
            "rect" if n.len() == 4 => self.rect = (int(0, 65535), int(1, 65535), int(2, 65535), int(3, 65535)),
            "release" => input::release(&mut self.held),
            _ => {}
        }
    }
}

pub fn run() {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let (tx, rx) = channel::<String>();
    thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let mut desk = Desk { now: None, secure: false, rect: (0, 0, 0, 0), held: State::default() };
    // view 1: pictures of the protected desktop; 2: of any desktop (tests). ready: the phone drew the last one.
    let (mut view, mut ready, mut seen, mut last) = (0, true, 0u64, Instant::now() - EVERY);
    loop {
        if desk.follow() {
            seen = 0;
            if !say(2, if desk.secure { b"secure" } else { b"normal" }) {
                break;
            }
        }
        match rx.recv_timeout(Duration::from_millis(40)) {
            Ok(line) => {
                // The prompt may have opened between two commands: never type into the wrong desktop.
                desk.follow();
                match line.as_str() {
                    "view 0" => view = 0,
                    "view 1" => (view, ready, seen) = (1, true, 0),
                    "view 2" => (view, ready, seen) = (2, true, 0),
                    "next" => ready = true,
                    line => desk.run(line),
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        if ready && last.elapsed() >= EVERY && (view == 2 || view == 1 && desk.secure) {
            last = Instant::now();
            if let Ok((picture, hash)) = capture(desk.area(), seen) {
                seen = hash;
                if let Some(picture) = picture {
                    ready = false;
                    if !say(1, &picture) {
                        break;
                    }
                }
            }
        }
    }
    input::release(&mut desk.held);
}

/// The screen as [width][height][JPEG], or None when nothing changed since `seen`.
fn capture((x, y, w, h): (i32, i32, i32, i32), seen: u64) -> Result<(Option<Vec<u8>>, u64)> {
    unsafe {
        let (tw, th) = if w > MAX_WIDTH { (MAX_WIDTH, h * MAX_WIDTH / w) } else { (w, h) };
        let screen = GetDC(None);
        let dc = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, tw, th);
        let old = SelectObject(dc, bitmap.into());
        SetStretchBltMode(dc, HALFTONE);
        let drawn = StretchBlt(dc, 0, 0, tw, th, Some(screen), x, y, w, h, ROP_CODE(SRCCOPY.0 | CAPTUREBLT.0)).as_bool();
        SelectObject(dc, old);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: tw, biHeight: -th, biPlanes: 1, biBitCount: 32, ..Default::default() },
            ..Default::default()
        };
        let mut pixels = vec![0u8; (tw * th * 4) as usize];
        let rows = GetDIBits(dc, bitmap, 0, th as u32, Some(pixels.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS);
        let _ = (DeleteObject(bitmap.into()), DeleteDC(dc));
        ReleaseDC(None, screen);
        if !drawn || rows != th {
            return Err(E_FAIL.into());
        }
        let mut hasher = DefaultHasher::new();
        pixels.hash(&mut hasher);
        let hash = hasher.finish().max(1);
        if hash == seen {
            return Ok((None, hash));
        }
        for quality in [72, 50, 30, 15] {
            let mut out = Vec::with_capacity(MAX_BYTES);
            out.extend((tw as u16).to_le_bytes());
            out.extend((th as u16).to_le_bytes());
            let done = jpeg_encoder::Encoder::new(&mut out, quality).encode(&pixels, tw as u16, th as u16, jpeg_encoder::ColorType::Bgra);
            if done.is_ok() && out.len() <= MAX_BYTES {
                return Ok((Some(out), hash));
            }
        }
        Err(E_FAIL.into())
    }
}
