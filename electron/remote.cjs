// Controle remoto do PC (somente a mesma conta; ver AGENTS.md > "Controle remoto").
// O renderer recebe os comandos do aparelho pelo RTCDataChannel e repassa aqui; este modulo valida, converte
// coordenadas normalizadas (0..1 na tela capturada) em pixels fisicos e escreve no stdin do visor-input.exe.
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { existsSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, Notification, screen } = require('electron')

const exe = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'bin', 'visor-input.exe')
    : path.join(__dirname, 'capture-rs', 'target', 'release', 'visor-input.exe')

const available = () => process.platform === 'win32' && existsSync(exe())

// Teclas aceitas (VK do Windows). Bloqueia o resto para nao virar canal de qualquer coisa.
const VK_OK = new Set([
  0x08, 0x09, 0x0D, 0x10, 0x11, 0x12, 0x13, 0x14, 0x1B, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
  0x2C, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5,
  0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB2, 0xB3, 0xBA, 0xBB, 0xBC, 0xBD, 0xBE, 0xBF, 0xC0, 0xC1, 0xC2, 0xDB, 0xDC, 0xDD, 0xDE, 0xE2,
])
for (let v = 0x30; v <= 0x39; v++) VK_OK.add(v)
for (let v = 0x41; v <= 0x5A; v++) VK_OK.add(v)
for (let v = 0x60; v <= 0x6F; v++) VK_OK.add(v)
for (let v = 0x70; v <= 0x87; v++) VK_OK.add(v)

// Borda de "sendo controlado" so no PC: janela transparente, sem foco, que ignora o mouse, sempre no topo, sobre a
// tela controlada. setContentProtection = WDA_EXCLUDEFROMCAPTURE: fica fora da captura (WGC e Chromium), entao o
// celular nao a ve no video. Paleta do app: luz branca nas bordas, respirando devagar.
const FRAME_HTML = `<!doctype html><meta charset="utf-8"><title>Visor controle remoto</title><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
i{position:fixed;inset:0;border-radius:10px;pointer-events:none;
  box-shadow:inset 0 0 0 2px rgba(255,255,255,.85),inset 0 0 18px 4px rgba(255,255,255,.35),inset 0 0 60px 10px rgba(255,255,255,.12);
  animation:in .5s cubic-bezier(.22,1,.36,1) both,breathe 2.8s ease-in-out .5s infinite}
@keyframes in{from{opacity:0;transform:scale(1.01)}}
@keyframes breathe{50%{opacity:.55}}
@media (prefers-reduced-motion:reduce){i{animation:none}}
</style><i></i>`

function createFrame() {
  const w = new BrowserWindow({
    show: false, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, hasShadow: false, alwaysOnTop: true, fullscreenable: false, backgroundColor: '#00000000',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  })
  w.setContentProtection(true)
  w.setIgnoreMouseEvents(true)
  w.setAlwaysOnTop(true, 'screen-saver')
  w.setVisibleOnAllWorkspaces?.(true)
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(FRAME_HTML))
  return w
}

function registerRemote(getWin) {
  let frameWin = null
  // Mostra a borda na tela da sessao (null = esconde e libera a janela).
  function frame(displayId) {
    if (displayId == null) { if (frameWin && !frameWin.isDestroyed()) frameWin.destroy(); frameWin = null; return }
    const d = screen.getAllDisplays().find((x) => String(x.id) === String(displayId)) ?? screen.getPrimaryDisplay()
    if (!frameWin || frameWin.isDestroyed()) frameWin = createFrame()
    frameWin.setBounds(d.bounds)
    frameWin.showInactive()
    frameWin.moveTop()
  }
  const refit = () => { if (session && frameWin) frame(session.displayId) }
  screen.on('display-metrics-changed', refit)
  screen.on('display-removed', refit)
  let child = null
  let session = null // { displayId, rect }

  const fromMain = (e) => e.sender === getWin()?.webContents && e.senderFrame === e.sender.mainFrame

  function helper() {
    if (child && !child.killed && child.exitCode === null) return child
    if (!available()) return null
    try {
      const c = spawn(exe(), [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
      child = c
      c.on('error', () => { if (child === c) child = null })
      c.on('exit', () => { if (child === c) child = null })
      c.stdin.on('error', () => {})
      // Cursor do PC (posicao fisica + forma), so quando muda: vai direto ao renderer, sem polling.
      createInterface({ input: c.stdout }).on('line', (line) => {
        const [tag, px, py, shape] = line.split(' ')
        if (tag !== 'c' || !session) return
        const r = session.rect, w = getWin()
        const n = (v) => Math.round(Math.max(-0.05, Math.min(1.05, v)) * 100000) / 100000
        w?.webContents.send('remote:cursor-move', { x: n((Number(px) - r.x) / (r.width - 1)), y: n((Number(py) - r.y) / (r.height - 1)), k: shape || 'arrow' })
      })
      if (session) c.stdin.write('watch 1\n')
    } catch {
      child = null
    }
    return child
  }

  const write = (line) => { const c = helper(); if (c) c.stdin.write(line + '\n') }

  // Retangulo fisico da tela capturada. dipToScreenRect converte considerando a escala de cada monitor.
  function rectOf(displayId) {
    const all = screen.getAllDisplays()
    const d = all.find((x) => String(x.id) === String(displayId)) ?? screen.getPrimaryDisplay()
    try { return screen.dipToScreenRect(null, d.bounds) } catch { return d.bounds }
  }

  function stop() {
    if (session) { write('release'); write('watch 0') }
    session = null
    frame(null)
  }

  ipcMain.handle('remote:available', () => available())
  ipcMain.handle('remote:hostname', () => os.hostname())

  // Telas para capturar, com o display do Electron de cada uma.
  ipcMain.handle('remote:displays', async (e) => {
    if (!fromMain(e)) return []
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
    const displays = screen.getAllDisplays()
    const primary = screen.getPrimaryDisplay().id
    return sources.map((s, i) => {
      const d = displays.find((x) => String(x.id) === String(s.display_id)) ?? displays[i] ?? displays[0]
      const size = d ? { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) } : {}
      return { sourceId: s.id, displayId: String(d?.id ?? s.display_id), name: `Tela ${i + 1}`, primary: d?.id === primary, ...size }
    })
  })

  ipcMain.handle('remote:session', (e, opts) => {
    if (!fromMain(e)) return false
    if (!opts) { stop(); return true }
    if (!available()) return false
    session = { displayId: String(opts.displayId ?? '') }
    session.rect = rectOf(session.displayId)
    write('watch 1')
    frame(session.displayId)
    if (opts.device && Notification.isSupported())
      new Notification({ title: 'Controle remoto', body: `${String(opts.device).slice(0, 40)} conectado`, silent: false }).show()
    return true
  })

  ipcMain.handle('remote:display', (e, displayId) => {
    if (!fromMain(e) || !session) return false
    session.displayId = String(displayId)
    session.rect = rectOf(session.displayId)
    frame(session.displayId)
    return true
  })

  // Cursor normalizado na tela da sessao (o controller acompanha com o zoom).
  ipcMain.handle('remote:cursor', (e) => {
    if (!fromMain(e) || !session) return null
    const d = screen.getAllDisplays().find((x) => String(x.id) === session.displayId) ?? screen.getPrimaryDisplay()
    const p = screen.getCursorScreenPoint(), b = d.bounds
    const r = (v) => Math.round(Math.max(0, Math.min(1, v)) * 10000) / 10000
    return { x: r((p.x - b.x) / b.width), y: r((p.y - b.y) / b.height) }
  })

  ipcMain.handle('remote:clipboard', (e, text) => {
    if (!fromMain(e) || !session) return null
    if (typeof text === 'string') { clipboard.writeText(text.slice(0, 100000)); return true }
    return clipboard.readText().slice(0, 100000)
  })

  // Comandos de entrada (alta frequencia): send, sem resposta.
  ipcMain.on('remote:input', (e, m) => {
    if (!fromMain(e) || !session || !m || typeof m !== 'object') return
    const int = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)))
    switch (m.t) {
      case 'pos': {
        const x = Number(m.x), y = Number(m.y)
        if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return
        const r = session.rect
        write(`pos ${Math.round(r.x + x * (r.width - 1))} ${Math.round(r.y + y * (r.height - 1))}`)
        break
      }
      case 'rel': write(`rel ${int(m.dx, -4000, 4000)} ${int(m.dy, -4000, 4000)}`); break
      case 'btn': if ([0, 1, 2, 3, 4].includes(m.b)) write(`btn ${m.b} ${m.d ? 1 : 0}`); break
      case 'wheel': write(`wheel ${int(m.dy, -2400, 2400)} ${int(m.dx, -2400, 2400)}`); break
      case 'key': if (VK_OK.has(m.vk)) write(`key ${m.vk} ${m.d ? 1 : 0}`); break
      case 'text': {
        const s = typeof m.s === 'string' ? m.s.replace(/[\r\n\u0000-\u001f]/g, '').slice(0, 500) : ''
        if (s) write(`text ${s}`)
        break
      }
      case 'lock': write('lock'); break
      case 'release': write('release'); break
    }
  })

  return () => {
    stop()
    if (child) { try { child.stdin.end() } catch { /* fechado */ } }
  }
}

module.exports = { registerRemote }
