// Teclas do controle remoto: codigo do navegador -> tecla virtual (VK) do Windows.
// KeyboardEvent.code -> tecla virtual do Windows (controle a partir de um computador ou teclado fisico).
const CODE_VK = {
  Backspace: 0x08, Tab: 0x09, Enter: 0x0D, NumpadEnter: 0x0D, ShiftLeft: 0xA0, ShiftRight: 0xA1, ControlLeft: 0xA2, ControlRight: 0xA3,
  AltLeft: 0xA4, AltRight: 0xA5, Pause: 0x13, CapsLock: 0x14, Escape: 0x1B, Space: 0x20, PageUp: 0x21, PageDown: 0x22, End: 0x23, Home: 0x24,
  ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28, PrintScreen: 0x2C, Insert: 0x2D, Delete: 0x2E,
  MetaLeft: 0x5B, MetaRight: 0x5C, ContextMenu: 0x5D,
  Numpad0: 0x60, Numpad1: 0x61, Numpad2: 0x62, Numpad3: 0x63, Numpad4: 0x64, Numpad5: 0x65, Numpad6: 0x66, Numpad7: 0x67, Numpad8: 0x68, Numpad9: 0x69,
  NumpadMultiply: 0x6A, NumpadAdd: 0x6B, NumpadComma: 0x6C, NumpadSubtract: 0x6D, NumpadDecimal: 0x6E, NumpadDivide: 0x6F,
  Semicolon: 0xBA, Equal: 0xBB, Comma: 0xBC, Minus: 0xBD, Period: 0xBE, Slash: 0xBF, Backquote: 0xC0, IntlRo: 0xC1,
  BracketLeft: 0xDB, Backslash: 0xDC, BracketRight: 0xDD, Quote: 0xDE, IntlBackslash: 0xE2,
  AudioVolumeMute: 0xAD, AudioVolumeDown: 0xAE, AudioVolumeUp: 0xAF, MediaTrackNext: 0xB0, MediaTrackPrevious: 0xB1, MediaStop: 0xB2, MediaPlayPause: 0xB3,
}
export function codeToVk(code) {
  if (CODE_VK[code]) return CODE_VK[code]
  let m = code.match(/^Key([A-Z])$/)
  if (m) return m[1].charCodeAt(0)
  m = code.match(/^Digit(\d)$/)
  if (m) return 0x30 + Number(m[1])
  m = code.match(/^F(\d{1,2})$/)
  if (m && +m[1] >= 1 && +m[1] <= 24) return 0x6F + Number(m[1])
  return 0
}

export const VK = {
  BACK: 0x08, TAB: 0x09, ENTER: 0x0D, SHIFT: 0xA0, CTRL: 0xA2, ALT: 0xA4, ESC: 0x1B, SPACE: 0x20, PGUP: 0x21, PGDN: 0x22, END: 0x23, HOME: 0x24,
  LEFT: 0x25, UP: 0x26, RIGHT: 0x27, DOWN: 0x28, DEL: 0x2E, INS: 0x2D, PRINT: 0x2C, WIN: 0x5B, F4: 0x73, F5: 0x74, F11: 0x7A,
  MUTE: 0xAD, VOLDOWN: 0xAE, VOLUP: 0xAF, NEXT: 0xB0, PREV: 0xB1, PLAY: 0xB3,
  A: 0x41, C: 0x43, D: 0x44, E: 0x45, F: 0x46, L: 0x4C, P: 0x50, R: 0x52, S: 0x53, T: 0x54, V: 0x56, W: 0x57, X: 0x58, Y: 0x59, Z: 0x5A,
}

// Letra ou digito digitado com Ctrl/Alt/Win fixos vira tecla de verdade (texto Unicode nao dispara atalhos).
export function charToVk(ch) {
  const c = ch.toUpperCase()
  return /^[A-Z0-9]$/.test(c) ? c.charCodeAt(0) : ch === ' ' ? VK.SPACE : 0
}
