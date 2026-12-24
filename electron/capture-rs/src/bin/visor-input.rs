// visor-input: injeta mouse e teclado no Windows para o controle remoto do Visor.
// Le comandos de texto do stdin, um por linha (o processo principal do Electron valida e converte antes):
//   pos X Y          cursor em pixels fisicos da area de trabalho virtual (SetCursorPos)
//   rel DX DY        movimento relativo (SendInput; funciona em jogos com raw input)
//   btn B D          botao B (0 esquerdo, 1 direito, 2 meio, 3 voltar, 4 avancar), D = 1 aperta / 0 solta
//   wheel DY DX      roda vertical/horizontal em unidades de WHEEL_DELTA (120 = um degrau)
//   key VK D         tecla virtual VK, D = 1 aperta / 0 solta
//   text TEXTO       digita o texto (KEYEVENTF_UNICODE), sem quebras de linha
//   wake             acorda o monitor (movimento nulo do mouse), sem deslocar o cursor
//   border X Y W H   luz branca nas bordas do monitor controlado, fora da captura (pixels fisicos); sem valores, some
//   lock             bloqueia o Windows
//   release          solta tudo o que estiver apertado (fim da sessao)
//   watch 1|0        liga/desliga o relato do cursor no stdout: "c X Y FORMA" (pixels fisicos), so quando muda.
//                    O controle desenha o cursor localmente (a captura vai sem ele): bem menos atraso.
// Tambem solta tudo ao fechar o stdin. Nao injeta na area de trabalho segura (UAC, tela de bloqueio)
// nem em janelas elevadas: limite do Windows (UIPI) para processos sem privilegio.
//   privacy 1|0      cobre todos os monitores de preto para quem esta no PC; quem controla continua vendo
//   events 1|0       relata "s", "b" (estado e area de transferencia; ver pc.rs); edit 1|0 relata o campo de texto ("e")
//   q ID CMD ARGS    consulta respondida com "r ID JSON" (janelas, volume, midia, processos...; ver pc.rs)
// `visor-input apps` lista os programas instalados e responde pelos icones.
#[path = "../border.rs"]
mod border;
#[path = "../pc.rs"]
mod pc;

use std::collections::HashSet;
use std::io::{self, BufRead};
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::core::PCWSTR;
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorInfo, LoadCursorW, SetCursorPos, CURSORINFO, CURSOR_SHOWING, IDC_APPSTARTING, IDC_ARROW, IDC_CROSS,
    IDC_HAND, IDC_IBEAM, IDC_NO, IDC_SIZEALL, IDC_SIZENESW, IDC_SIZENS, IDC_SIZENWSE, IDC_SIZEWE, IDC_WAIT,
};

static WATCH: AtomicBool = AtomicBool::new(false);

// Cursor position and standard shape, ~250 Hz while watching; prints only changes.
fn watch_cursor() {
    let ids: [(PCWSTR, &str); 12] = [
        (IDC_ARROW, "arrow"), (IDC_IBEAM, "text"), (IDC_HAND, "hand"), (IDC_WAIT, "wait"),
        (IDC_APPSTARTING, "progress"), (IDC_CROSS, "cross"), (IDC_SIZEWE, "ew"), (IDC_SIZENS, "ns"),
        (IDC_SIZENWSE, "nwse"), (IDC_SIZENESW, "nesw"), (IDC_SIZEALL, "move"), (IDC_NO, "no"),
    ];
    let table: Vec<(usize, &str)> = ids
        .iter()
        .filter_map(|(id, name)| unsafe { LoadCursorW(None, *id) }.ok().map(|h| (h.0 as usize, *name)))
        .collect();
    let mut last = (i32::MIN, i32::MIN, "");
    loop {
        if !WATCH.load(Ordering::Relaxed) {
            last = (i32::MIN, i32::MIN, "");
            thread::sleep(Duration::from_millis(50));
            continue;
        }
        let mut info = CURSORINFO { cbSize: size_of::<CURSORINFO>() as u32, ..Default::default() };
        if unsafe { GetCursorInfo(&mut info) }.is_ok() {
            let shape = if info.flags.0 & CURSOR_SHOWING.0 == 0 {
                "none"
            } else {
                let h = info.hCursor.0 as usize;
                table.iter().find(|(x, _)| *x == h).map(|(_, n)| *n).unwrap_or("arrow")
            };
            let now = (info.ptScreenPos.x, info.ptScreenPos.y, shape);
            if now != last {
                last = now;
                pc::say(&format!("c {} {} {}", now.0, now.1, now.2));
            }
        }
        thread::sleep(Duration::from_millis(4));
    }
}

struct State {
    keys: HashSet<u16>,
    buttons: HashSet<u8>,
}

fn send(inputs: &[INPUT]) {
    if inputs.is_empty() {
        return;
    }
    unsafe {
        SendInput(inputs, size_of::<INPUT>() as i32);
    }
}

fn mouse(flags: MOUSE_EVENT_FLAGS, dx: i32, dy: i32, data: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

fn keyboard(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

// Teclas que precisam da flag "estendida" (setas, Insert/Delete, Home/End, PgUp/PgDn, Win, Ctrl/Alt direitos...).
fn extended(vk: u16) -> bool {
    matches!(
        vk,
        0x21..=0x28 | 0x2D | 0x2E | 0x5B | 0x5C | 0x5D | 0x6F | 0x90 | 0xA3 | 0xA5 | 0x2C | 0xAD..=0xB7
    )
}

fn key(state: &mut State, vk: u16, down: bool) {
    if vk == 0 || vk > 0xFE {
        return;
    }
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if extended(vk) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if !down {
        flags |= KEYEVENTF_KEYUP;
    }
    send(&[keyboard(vk, scan, flags)]);
    if down {
        state.keys.insert(vk);
    } else {
        state.keys.remove(&vk);
    }
}

fn button(state: &mut State, b: u8, down: bool) {
    let (flags, data) = match (b, down) {
        (0, true) => (MOUSEEVENTF_LEFTDOWN, 0),
        (0, false) => (MOUSEEVENTF_LEFTUP, 0),
        (1, true) => (MOUSEEVENTF_RIGHTDOWN, 0),
        (1, false) => (MOUSEEVENTF_RIGHTUP, 0),
        (2, true) => (MOUSEEVENTF_MIDDLEDOWN, 0),
        (2, false) => (MOUSEEVENTF_MIDDLEUP, 0),
        (3, true) => (MOUSEEVENTF_XDOWN, 1),
        (3, false) => (MOUSEEVENTF_XUP, 1),
        (4, true) => (MOUSEEVENTF_XDOWN, 2),
        (4, false) => (MOUSEEVENTF_XUP, 2),
        _ => return,
    };
    send(&[mouse(flags, 0, 0, data)]);
    if down {
        state.buttons.insert(b);
    } else {
        state.buttons.remove(&b);
    }
}

fn text(s: &str) {
    let mut inputs = Vec::new();
    for unit in s.encode_utf16() {
        inputs.push(keyboard(0, unit, KEYEVENTF_UNICODE));
        inputs.push(keyboard(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
    }
    for chunk in inputs.chunks(64) {
        send(chunk);
    }
}

fn release(state: &mut State) {
    for b in state.buttons.clone() {
        button(state, b, false);
    }
    for vk in state.keys.clone() {
        key(state, vk, false);
    }
}

fn num<T: std::str::FromStr>(part: Option<&str>) -> Option<T> {
    part?.parse().ok()
}

fn main() {
    unsafe {
        // Coordenadas fisicas: o Electron converte com screen.dipToScreenRect antes de mandar.
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    if std::env::args().nth(1).as_deref() == Some("apps") {
        return pc::apps();
    }
    let mut state = State { keys: HashSet::new(), buttons: HashSet::new() };
    let (queries, shots) = (pc::worker(), pc::worker()); // window pictures are slow: they have their own line
    thread::spawn(watch_cursor);
    thread::spawn(pc::watch);
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let (cmd, rest) = line.split_once(' ').unwrap_or((line.as_str(), ""));
        let mut parts = rest.split(' ');
        match cmd {
            "pos" => {
                if let (Some(x), Some(y)) = (num::<i32>(parts.next()), num::<i32>(parts.next())) {
                    unsafe {
                        let _ = SetCursorPos(x, y);
                    }
                }
            }
            "rel" => {
                if let (Some(dx), Some(dy)) = (num::<i32>(parts.next()), num::<i32>(parts.next())) {
                    send(&[mouse(MOUSEEVENTF_MOVE, dx.clamp(-4000, 4000), dy.clamp(-4000, 4000), 0)]);
                }
            }
            "btn" => {
                if let (Some(b), Some(d)) = (num::<u8>(parts.next()), num::<u8>(parts.next())) {
                    button(&mut state, b, d == 1);
                }
            }
            "wheel" => {
                let dy = num::<i32>(parts.next()).unwrap_or(0).clamp(-2400, 2400);
                let dx = num::<i32>(parts.next()).unwrap_or(0).clamp(-2400, 2400);
                let mut inputs = Vec::new();
                if dy != 0 {
                    inputs.push(mouse(MOUSEEVENTF_WHEEL, 0, 0, dy));
                }
                if dx != 0 {
                    inputs.push(mouse(MOUSEEVENTF_HWHEEL, 0, 0, dx));
                }
                send(&inputs);
            }
            "key" => {
                if let (Some(vk), Some(d)) = (num::<u16>(parts.next()), num::<u8>(parts.next())) {
                    key(&mut state, vk, d == 1);
                }
            }
            "text" => text(rest),
            "border" => {
                let n: Vec<i32> = parts.filter_map(|p| p.parse().ok()).collect();
                border::set(if let [x, y, w, h] = n[..] { Some((x, y, w, h)) } else { None });
            }
            "wake" => send(&[mouse(MOUSEEVENTF_MOVE, 1, 0, 0), mouse(MOUSEEVENTF_MOVE, -1, 0, 0)]),
            "lock" => unsafe {
                release(&mut state);
                let _ = LockWorkStation();
            },
            "release" => release(&mut state),
            "privacy" => border::cover(rest.trim() == "1"),
            "events" => pc::EVENTS.store(rest.trim() == "1", Ordering::Relaxed),
            "edit" => pc::EDIT.store(rest.trim() == "1", Ordering::Relaxed),
            "q" => {
                let line = if rest.contains(" shot ") { &shots } else { &queries };
                let _ = line.send(rest.to_string());
            }
            "watch" => WATCH.store(rest.trim() == "1", Ordering::Relaxed),
            _ => {}
        }
    }
    release(&mut state);
}
