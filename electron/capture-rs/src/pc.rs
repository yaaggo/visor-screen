//! What the remote control needs to know about the PC besides mouse and keyboard: open windows, volume, media,
//! processes, files on the clipboard, focused text field and whether Windows is blocking input right now.
//! Every query runs on one worker thread, so a slow answer never delays the mouse.
use std::{
    collections::HashMap,
    fmt::Write as _,
    io::{self, BufRead, Write as _},
    mem::size_of,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{Sender, channel},
    },
    thread,
    time::Duration,
};
use windows::{
    Media::Control::{
        GlobalSystemMediaTransportControlsSession as MediaSession, GlobalSystemMediaTransportControlsSessionManager as MediaManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Playback,
    },
    Win32::{
        Foundation::*,
        Graphics::{Dwm::*, Gdi::*},
        Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow},
        Media::Audio::{Endpoints::IAudioEndpointVolume, *},
        Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation},
        System::{
            Com::*,
            DataExchange::*,
            Diagnostics::ToolHelp::*,
            Memory::*,
            Power::SetSuspendState,
            ProcessStatus::*,
            StationsAndDesktops::*,
            Threading::*,
            Variant::VARIANT,
        },
        UI::{
            Accessibility::*,
            Input::KeyboardAndMouse::{INPUT, INPUT_MOUSE, SendInput},
            Shell::{BHID_EnumItems, DragQueryFileW, FOLDERID_AppsFolder, HDROP, IEnumShellItems, IShellItem, IShellItemImageFactory, KF_FLAG_DONT_VERIFY, SHGetKnownFolderItem, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING, SIIGBF_ICONONLY, DROPFILES},
            WindowsAndMessaging::*,
        },
    },
    core::{BOOL, Interface, PWSTR, Result, w},
};

/// One line on stdout, whole: several threads write to it.
pub fn say(line: &str) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{line}").and_then(|_| out.flush());
}

fn json(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

// ---------- queries: "q ID COMMAND ARGS" -> "r ID JSON" ----------

pub fn worker() -> Sender<String> {
    let (tx, rx) = channel::<String>();
    thread::spawn(move || {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        for line in rx {
            let (id, rest) = line.split_once(' ').unwrap_or((&line, ""));
            let (cmd, args) = rest.split_once(' ').unwrap_or((rest, ""));
            let answer = answer(cmd, args).unwrap_or_else(|err| {
                eprintln!("[visor-input] {cmd}: {err}");
                "null".into()
            });
            say(&format!("r {id} {answer}"));
        }
    });
    tx
}

fn answer(cmd: &str, args: &str) -> Result<String> {
    let n: Vec<i64> = args.split(' ').filter_map(|p| p.parse().ok()).collect();
    let hwnd = || HWND(n.first().copied().unwrap_or(0) as *mut _);
    match cmd {
        "windows" => Ok(windows()),
        "focus" => Ok(focus(hwnd()).to_string()),
        "close" => unsafe { PostMessageW(Some(hwnd()), WM_CLOSE, WPARAM(0), LPARAM(0)) }.map(|_| "true".into()),
        "min" => unsafe { ShowWindowAsync(hwnd(), SW_MINIMIZE) }.ok().map(|_| "true".into()),
        "max" => {
            focus(hwnd());
            unsafe {
                let mode = if IsZoomed(hwnd()).as_bool() { SW_RESTORE } else { SW_MAXIMIZE };
                let _ = ShowWindowAsync(hwnd(), mode);
            }
            Ok("true".into())
        }
        "here" if n.len() == 5 => Ok(bring(hwnd(), (n[1] as i32, n[2] as i32, n[3] as i32, n[4] as i32)).to_string()),
        "shot" => shot(hwnd()),
        "volume" => volume(n.first().copied(), n.get(1).copied()),
        "media" => media(args),
        "procs" => procs(),
        "kill" => Ok(kill(n.first().copied().unwrap_or(0) as u32).to_string()),
        "setfiles" => set_files(args).map(|_| "true".into()),
        "getfiles" => Ok(get_files()),
        "sleep" => Ok(unsafe { SetSuspendState(false, false, false) }.to_string()),
        "screenoff" => unsafe {
            // 2 = off. Posted: a hung window must not hold the worker.
            PostMessageW(Some(HWND_BROADCAST), WM_SYSCOMMAND, WPARAM(SC_MONITORPOWER as usize), LPARAM(2)).map(|_| "true".into())
        },
        _ => Ok("null".into()),
    }
}

// ---------- windows ----------

fn exe_of(pid: u32) -> String {
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return String::new();
        };
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(process);
        if ok { String::from_utf16_lossy(&buf[..len as usize]) } else { String::new() }
    }
}

fn pid_of(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

fn class_of(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..len.max(0) as usize])
}

/// The windows Alt+Tab shows: visible, titled, not a tool window, not cloaked (suspended UWP, other desktops).
unsafe extern "system" fn collect(hwnd: HWND, out: LPARAM) -> BOOL {
    unsafe {
        let list = &mut *(out.0 as *mut Vec<HWND>);
        if !IsWindowVisible(hwnd).as_bool() || GetWindowTextLengthW(hwnd) == 0 {
            return TRUE;
        }
        let style = WINDOW_EX_STYLE(GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32);
        let owned = GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.is_invalid());
        if style.contains(WS_EX_TOOLWINDOW) || style.contains(WS_EX_NOACTIVATE) || (owned && !style.contains(WS_EX_APPWINDOW)) {
            return TRUE;
        }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), size_of::<u32>() as u32);
        if cloaked == 0 && class_of(hwnd) != "Progman" {
            list.push(hwnd);
        }
        TRUE
    }
}

fn windows() -> String {
    let mut list: Vec<HWND> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(collect), LPARAM(&mut list as *mut _ as isize));
    }
    let front = unsafe { GetForegroundWindow() };
    let items: Vec<String> = list
        .into_iter()
        .map(|hwnd| {
            let mut buf = [0u16; 256];
            let len = unsafe { GetWindowTextW(hwnd, &mut buf) }.max(0) as usize;
            let pid = pid_of(hwnd);
            format!(
                r#"{{"id":{},"pid":{},"title":{},"exe":{},"min":{},"max":{},"front":{}}}"#,
                hwnd.0 as usize,
                pid,
                json(&String::from_utf16_lossy(&buf[..len])),
                json(&exe_of(pid)),
                unsafe { IsIconic(hwnd) }.as_bool(),
                unsafe { IsZoomed(hwnd) }.as_bool(),
                hwnd == front
            )
        })
        .collect();
    format!("[{}]", items.join(","))
}

/// Windows only lets the process behind the latest input change the foreground window: an empty mouse event makes it us.
fn focus(hwnd: HWND) -> bool {
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return false;
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindowAsync(hwnd, SW_RESTORE);
        }
        for _ in 0..3 {
            SendInput(&[INPUT { r#type: INPUT_MOUSE, ..Default::default() }], size_of::<INPUT>() as i32);
            let _ = SetForegroundWindow(hwnd);
            thread::sleep(Duration::from_millis(40));
            if GetForegroundWindow() == hwnd {
                return true;
            }
        }
        false
    }
}

/// Moves a window to the controlled monitor, keeping it maximized if it was.
fn bring(hwnd: HWND, (x, y, w, h): (i32, i32, i32, i32)) -> bool {
    unsafe {
        let max = IsZoomed(hwnd).as_bool();
        if max || IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let mut r = RECT::default();
        let _ = GetWindowRect(hwnd, &mut r);
        let (cw, ch) = ((r.right - r.left).min(w), (r.bottom - r.top).min(h - 48));
        let moved = SetWindowPos(hwnd, None, x + (w - cw) / 2, y + (h - ch) / 3, cw, ch, SWP_NOZORDER | SWP_ASYNCWINDOWPOS).is_ok();
        if max {
            thread::sleep(Duration::from_millis(80));
            let _ = ShowWindowAsync(hwnd, SW_MAXIMIZE);
        }
        focus(hwnd);
        moved
    }
}

const SHOT_W: i32 = 320;

/// Small picture of a window, even covered by others: {"w":320,"h":200,"d":"base64 BGRA"}. Electron's own window
/// thumbnails wait up to 5 s for each window that is not drawing.
fn shot(hwnd: HWND) -> Result<String> {
    const FULL_CONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(2); // also what the GPU draws (browsers, Electron)
    unsafe {
        let mut r = RECT::default();
        GetWindowRect(hwnd, &mut r)?;
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        if w < 32 || h < 32 || IsIconic(hwnd).as_bool() || IsHungAppWindow(hwnd).as_bool() {
            return Ok("null".into());
        }
        let small = (SHOT_W, (SHOT_W * h / w).clamp(40, 640));
        let screen = GetDC(None);
        let (full_dc, small_dc) = (CreateCompatibleDC(Some(screen)), CreateCompatibleDC(Some(screen)));
        let (full, tiny) = (CreateCompatibleBitmap(screen, w, h), CreateCompatibleBitmap(screen, small.0, small.1));
        let old = (SelectObject(full_dc, full.into()), SelectObject(small_dc, tiny.into()));
        let mut answer = "null".to_string();
        if PrintWindow(hwnd, full_dc, FULL_CONTENT).as_bool() {
            SetStretchBltMode(small_dc, HALFTONE);
            let _ = StretchBlt(small_dc, 0, 0, small.0, small.1, Some(full_dc), 0, 0, w, h, SRCCOPY);
            SelectObject(small_dc, old.1);
            let pixels = pixels(small_dc, tiny, small.0, small.1)?;
            if pixels.iter().any(|b| *b != 0) {
                answer = format!(r#"{{"w":{},"h":{},"d":"{}"}}"#, small.0, small.1, base64(&pixels));
            }
        }
        SelectObject(full_dc, old.0);
        let _ = (DeleteDC(full_dc), DeleteDC(small_dc), DeleteObject(full.into()), DeleteObject(tiny.into()));
        ReleaseDC(None, screen);
        Ok(answer)
    }
}

unsafe fn pixels(dc: HDC, bitmap: HBITMAP, w: i32, h: i32) -> Result<Vec<u8>> {
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, ..Default::default() },
        ..Default::default()
    };
    let mut out = vec![0u8; (w * h * 4) as usize];
    let rows = unsafe { GetDIBits(dc, bitmap, 0, h as u32, Some(out.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS) };
    if rows == h { Ok(out) } else { Err(E_FAIL.into()) }
}

// ---------- volume and media ----------

fn volume(level: Option<i64>, mute: Option<i64>) -> Result<String> {
    unsafe {
        let all: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let endpoint: IAudioEndpointVolume = all.GetDefaultAudioEndpoint(eRender, eConsole)?.Activate(CLSCTX_ALL, None)?;
        if let Some(v) = level.filter(|v| (0..=100).contains(v)) {
            endpoint.SetMasterVolumeLevelScalar(v as f32 / 100.0, std::ptr::null())?;
        }
        if let Some(m) = mute.filter(|m| *m >= 0) {
            endpoint.SetMute(m == 1, std::ptr::null())?;
        }
        let level = (endpoint.GetMasterVolumeLevelScalar()? * 100.0).round() as i32;
        Ok(format!(r#"{{"level":{level},"mute":{}}}"#, endpoint.GetMute()?.as_bool()))
    }
}

/// What is playing (browser, Spotify...) and the transport commands: play | next | prev | seek MS.
fn media(args: &str) -> Result<String> {
    let session: MediaSession = MediaManager::RequestAsync()?.join()?.GetCurrentSession()?;
    let mut parts = args.split(' ');
    match parts.next().unwrap_or("") {
        "play" => return Ok(session.TryTogglePlayPauseAsync()?.join()?.to_string()),
        "next" => return Ok(session.TrySkipNextAsync()?.join()?.to_string()),
        "prev" => return Ok(session.TrySkipPreviousAsync()?.join()?.to_string()),
        "seek" => {
            let ms: i64 = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
            return Ok(session.TryChangePlaybackPositionAsync(ms * 10_000)?.join()?.to_string());
        }
        _ => {}
    }
    let props = session.TryGetMediaPropertiesAsync()?.join()?;
    let play = session.GetPlaybackInfo()?;
    let line = session.GetTimelineProperties()?;
    let playing = play.PlaybackStatus()? == Playback::Playing;
    let start = line.StartTime()?.Duration;
    let mut pos = line.Position()?.Duration - start;
    let dur = line.EndTime()?.Duration - start;
    // The app reports the position only now and then: add what has played since.
    if playing && dur > 0 {
        let now = unsafe { windows::Win32::System::SystemInformation::GetSystemTimeAsFileTime() };
        let now = ((now.dwHighDateTime as i64) << 32) | now.dwLowDateTime as i64;
        pos = (pos + (now - line.LastUpdatedTime()?.UniversalTime).max(0)).min(dur);
    }
    Ok(format!(
        r#"{{"title":{},"artist":{},"app":{},"playing":{},"pos":{},"dur":{},"seek":{}}}"#,
        json(&props.Title()?.to_string()),
        json(&props.Artist()?.to_string()),
        json(&session.SourceAppUserModelId()?.to_string()),
        playing,
        pos / 10_000,
        dur / 10_000,
        play.Controls()?.IsPlaybackPositionEnabled()?
    ))
}

// ---------- processes ----------

/// [[pid, "name", cpu time in ms, bytes]]: the caller turns two readings into a percentage.
fn procs() -> Result<String> {
    let mut items = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?;
        let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snap, &mut entry).is_ok();
        while more {
            // Denied = another user's or protected process: nothing to show or end there.
            if let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, entry.th32ProcessID) {
                let (mut born, mut died, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
                let mut mem = PROCESS_MEMORY_COUNTERS::default();
                let time = |t: &FILETIME| ((t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64) / 10_000;
                if GetProcessTimes(process, &mut born, &mut died, &mut kernel, &mut user).is_ok()
                    && K32GetProcessMemoryInfo(process, &mut mem, size_of::<PROCESS_MEMORY_COUNTERS>() as u32).as_bool()
                {
                    let end = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(0);
                    let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
                    items.push(format!("[{},{},{},{}]", entry.th32ProcessID, json(&name), time(&kernel) + time(&user), mem.WorkingSetSize));
                }
                let _ = CloseHandle(process);
            }
            more = Process32NextW(snap, &mut entry).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    Ok(format!("[{}]", items.join(",")))
}

fn kill(pid: u32) -> bool {
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_TERMINATE, false, pid) else { return false };
        let ok = TerminateProcess(process, 1).is_ok();
        let _ = CloseHandle(process);
        ok
    }
}

// ---------- files on the clipboard (Ctrl+V pastes them in Explorer, chats, e-mail...) ----------

const CF_HDROP: u32 = 15;

/// Paths separated by tabs.
fn set_files(paths: &str) -> Result<()> {
    let mut names: Vec<u16> = Vec::new();
    for path in paths.split('\t').filter(|p| !p.is_empty()) {
        names.extend(wide(path));
    }
    names.push(0);
    let head = size_of::<DROPFILES>();
    unsafe {
        let mem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, head + names.len() * 2)?;
        let at = GlobalLock(mem).cast::<u8>();
        std::ptr::write_unaligned(at.cast::<DROPFILES>(), DROPFILES { pFiles: head as u32, fWide: TRUE, ..Default::default() });
        std::ptr::copy_nonoverlapping(names.as_ptr().cast::<u8>(), at.add(head), names.len() * 2);
        let _ = GlobalUnlock(mem);
        // Without an owner window EmptyClipboard leaves none, and SetClipboardData may then fail. It is destroyed right
        // after: this thread has no message loop to answer for the clipboard (the data stays).
        let owner = CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), None, WINDOW_STYLE(0), 0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None)?;
        open_clipboard(Some(owner))?;
        let done = EmptyClipboard().and_then(|_| SetClipboardData(CF_HDROP, Some(HANDLE(mem.0))));
        let _ = CloseClipboard();
        let _ = DestroyWindow(owner);
        done.map(|_| ()) // the clipboard owns the memory now
    }
}

fn get_files() -> String {
    let mut items = Vec::new();
    unsafe {
        if open_clipboard(None).is_ok() {
            if let Ok(data) = GetClipboardData(CF_HDROP) {
                let drop = HDROP(data.0);
                for i in 0..DragQueryFileW(drop, u32::MAX, None) {
                    let mut buf = vec![0u16; DragQueryFileW(drop, i, None) as usize + 1];
                    let len = DragQueryFileW(drop, i, Some(&mut buf)) as usize;
                    items.push(json(&String::from_utf16_lossy(&buf[..len])));
                }
            }
            let _ = CloseClipboard();
        }
    }
    format!("[{}]", items.join(","))
}

/// Another program may be holding it for a moment.
unsafe fn open_clipboard(owner: Option<HWND>) -> Result<()> {
    for _ in 0..10 {
        if unsafe { OpenClipboard(owner) }.is_ok() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(15));
    }
    unsafe { OpenClipboard(owner) }
}

// ---------- events: "s STATE", "b 0|1", "e 0 | e 1 X Y W H" ----------

pub static EVENTS: AtomicBool = AtomicBool::new(false);
pub static EDIT: AtomicBool = AtomicBool::new(false);

/// s ok | admin (the window in front runs as administrator) | secure (UAC, lock screen): input goes nowhere in the last two.
/// b 1: the clipboard changed; b 0: changed, but the program asked not to be monitored (password managers).
/// e 1 X Y W H: a text field has the caret, there; e 0: no field focused.
pub fn watch() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let automation: Option<IUIAutomation> = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.ok();
    let hidden = unsafe { RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing")) };
    let mut state = "";
    let mut clip = unsafe { GetClipboardSequenceNumber() };
    let mut edit: Option<Option<(i32, i32, i32, i32)>> = None;
    loop {
        thread::sleep(Duration::from_millis(180));
        if !EVENTS.load(Ordering::Relaxed) {
            state = "";
            edit = None;
            clip = unsafe { GetClipboardSequenceNumber() };
            continue;
        }
        let now = blocked();
        if now != state {
            state = now;
            say(&format!("s {state}"));
        }
        let seq = unsafe { GetClipboardSequenceNumber() };
        if seq != clip {
            clip = seq;
            let private = unsafe { IsClipboardFormatAvailable(hidden) }.is_ok();
            say(if private { "b 0" } else { "b 1" });
        }
        if EDIT.load(Ordering::Relaxed) && state == "ok" {
            let now = caret(automation.as_ref());
            if edit != Some(now) {
                edit = Some(now);
                match now {
                    Some((x, y, w, h)) => say(&format!("e 1 {x} {y} {w} {h}")),
                    None => say("e 0"),
                }
            }
        } else {
            edit = None;
        }
    }
}

fn blocked() -> &'static str {
    unsafe {
        let Ok(desk) = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS) else {
            return "secure";
        };
        let _ = CloseDesktop(desk);
        let front = GetForegroundWindow();
        if front.is_invalid() {
            return "ok";
        }
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid_of(front)) else {
            return "ok";
        };
        let mut token = HANDLE::default();
        let state = match OpenProcessToken(process, TOKEN_QUERY, &mut token) {
            Ok(()) => {
                let mut up = TOKEN_ELEVATION::default();
                let mut len = 0;
                let read = GetTokenInformation(token, TokenElevation, Some((&mut up as *mut TOKEN_ELEVATION).cast()), size_of::<TOKEN_ELEVATION>() as u32, &mut len);
                let _ = CloseHandle(token);
                if read.is_ok() && up.TokenIsElevated != 0 { "admin" } else { "ok" }
            }
            Err(_) => "admin",
        };
        let _ = CloseHandle(process);
        state
    }
}

/// Where the text caret is, in physical pixels, when an editable field has the focus.
fn caret(automation: Option<&IUIAutomation>) -> Option<(i32, i32, i32, i32)> {
    unsafe {
        let mut info = GUITHREADINFO { cbSize: size_of::<GUITHREADINFO>() as u32, ..Default::default() };
        GetGUIThreadInfo(0, &mut info).ok()?;
        // 1. Classic Win32 caret.
        if !info.hwndCaret.is_invalid() {
            let r = info.rcCaret;
            let mut at = POINT { x: r.left, y: r.top };
            let _ = ClientToScreen(info.hwndCaret, &mut at);
            return Some((at.x, at.y, r.right - r.left, r.bottom - r.top));
        }
        let focus = if info.hwndFocus.is_invalid() { info.hwndActive } else { info.hwndFocus };
        if focus.is_invalid() {
            return None;
        }
        // 2. Programs that draw their own caret but publish it (Chrome, Edge, Electron, Office).
        let mut raw = std::ptr::null_mut();
        if AccessibleObjectFromWindow(focus, OBJID_CARET.0 as u32, &IAccessible::IID, &mut raw).is_ok() && !raw.is_null() {
            let object = IAccessible::from_raw(raw);
            let me = VARIANT::from(0i32);
            let (mut x, mut y, mut w, mut h) = (0, 0, 0, 0);
            if object.accLocation(&mut x, &mut y, &mut w, &mut h, &me).is_ok() && h > 0 {
                const INVISIBLE: i32 = 0x8000;
                let state = object.get_accState(&me).ok().and_then(|v| i32::try_from(&v).ok()).unwrap_or(0);
                return if state & INVISIBLE == 0 { Some((x, y, w, h)) } else { None };
            }
        }
        // Chromium only publishes the caret when there is one; asking UI Automation would turn its accessibility on.
        if class_of(focus).starts_with("Chrome_") {
            return None;
        }
        // 3. The rest (Windows 11 apps): the focused element says whether it takes text.
        let element = automation?.GetFocusedElement().ok()?;
        let kind = element.CurrentControlType().ok()?;
        if kind != UIA_EditControlTypeId && kind != UIA_DocumentControlTypeId {
            return None;
        }
        if let Ok(value) = element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            && value.CurrentIsReadOnly().is_ok_and(|r| r.as_bool())
        {
            return None;
        }
        let r = element.CurrentBoundingRectangle().ok()?;
        Some((r.left, r.top, r.right - r.left, r.bottom - r.top))
    }
}

// ---------- installed apps: `visor-input apps` ----------

const ICON: i32 = 48;

/// Start menu entries (classic and Store): "a ID<tab>NAME" each, "a" at the end. Then every line on stdin is an ID and
/// is answered with "i ID<tab>BASE64" (48x48 BGRA). On demand: the first read of each icon takes ~100 ms.
pub fn apps() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
    if let Err(err) = list_apps() {
        eprintln!("[visor-input] apps: {err}");
    }
}

fn list_apps() -> Result<()> {
    unsafe {
        let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DONT_VERIFY, None)?;
        let all: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
        let mut found = HashMap::new();
        loop {
            let mut next = [None];
            if all.Next(&mut next, None).is_err() {
                break;
            }
            let Some(item) = next[0].take() else { break };
            let text = |kind| {
                item.GetDisplayName(kind).ok().map(|p| {
                    let s = p.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(p.0.cast()));
                    s
                })
            };
            if let (Some(id), Some(name)) = (text(SIGDN_PARENTRELATIVEPARSING), text(SIGDN_NORMALDISPLAY))
                && !id.contains('\t')
                && !name.is_empty()
            {
                say(&format!("a {id}\t{name}"));
                found.insert(id, item);
            }
        }
        say("a");
        for id in io::stdin().lock().lines() {
            let Ok(id) = id else { break };
            let pixels = found.get(&id).and_then(|item| icon(item).ok()).unwrap_or_default();
            say(&format!("i {id}\t{}", base64(&pixels)));
        }
    }
    Ok(())
}

unsafe fn icon(item: &IShellItem) -> Result<Vec<u8>> {
    unsafe {
        let factory: IShellItemImageFactory = item.cast()?;
        let bitmap = factory.GetImage(SIZE { cx: ICON, cy: ICON }, SIIGBF_ICONONLY)?;
        let dc = CreateCompatibleDC(None);
        let out = pixels(dc, bitmap, ICON, ICON);
        let _ = DeleteDC(dc);
        let _ = DeleteObject(bitmap.into());
        out
    }
}

fn base64(data: &[u8]) -> String {
    const SET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            out.push(if i <= c.len() { SET[(n >> (18 - i * 6)) as usize & 63] as char } else { '=' });
        }
    }
    out
}
