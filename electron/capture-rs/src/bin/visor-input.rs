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
#[path = "../input.rs"]
mod input;
#[path = "../pc.rs"]
mod pc;

use std::io::{self, BufRead};
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use input::*;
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
    let mut state = State::default();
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
                    move_by(dx.clamp(-4000, 4000), dy.clamp(-4000, 4000));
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
                wheel(dy, dx);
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
            "wake" => {
                move_by(1, 0);
                move_by(-1, 0);
            }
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
