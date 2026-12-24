//! Mouse and keyboard injection (SendInput), shared by visor-input and visor-service. Remembers what is held down.
use std::collections::HashSet;
use std::mem::size_of;
use windows::Win32::UI::Input::KeyboardAndMouse::*;

#[derive(Default)]
pub struct State {
    keys: HashSet<u16>,
    buttons: HashSet<u8>,
}

pub fn send(inputs: &[INPUT]) {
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

pub fn key(state: &mut State, vk: u16, down: bool) {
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

pub fn button(state: &mut State, b: u8, down: bool) {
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

pub fn text(s: &str) {
    let mut inputs = Vec::new();
    for unit in s.encode_utf16() {
        inputs.push(keyboard(0, unit, KEYEVENTF_UNICODE));
        inputs.push(keyboard(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
    }
    for chunk in inputs.chunks(64) {
        send(chunk);
    }
}

pub fn release(state: &mut State) {
    for b in state.buttons.clone() {
        button(state, b, false);
    }
    for vk in state.keys.clone() {
        key(state, vk, false);
    }
}


pub fn move_by(dx: i32, dy: i32) {
    send(&[mouse(MOUSEEVENTF_MOVE, dx, dy, 0)]);
}

pub fn wheel(dy: i32, dx: i32) {
    let mut inputs = Vec::new();
    if dy != 0 {
        inputs.push(mouse(MOUSEEVENTF_WHEEL, 0, 0, dy));
    }
    if dx != 0 {
        inputs.push(mouse(MOUSEEVENTF_HWHEEL, 0, 0, dx));
    }
    send(&inputs);
}
