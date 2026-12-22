// Controle remoto do PC (somente a mesma conta; ver docs/controle-remoto.md).
// O renderer recebe os comandos do aparelho pelo RTCDataChannel e repassa aqui; este modulo valida, converte
// coordenadas normalizadas (0..1 na tela capturada) em pixels fisicos e escreve no stdin do visor-input.exe.
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { existsSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, clipboard, ipcMain, Notification, powerSaveBlocker, screen } = require('electron')
const { screenSources } = require('./screens.cjs')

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

function registerRemote(getWin) {
  // Resolucao, escala ou disposicao mudou (ex.: jogo em tela cheia): a borda e a conversao do cursor acompanham.
  const refit = () => {
    if (!session) return
    aim(session.displayId)
  }
  screen.on('display-metrics-changed', refit)
  screen.on('display-removed', refit)
  screen.on('display-added', refit)
  let child = null
  let session = null // { displayId, rect }
  let awake = null // powerSaveBlocker: monitor apagado nao gera quadros para a captura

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
      if (session) { const r = session.rect; c.stdin.write(`watch 1\nborder ${r.x} ${r.y} ${r.width} ${r.height}\n`) }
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

  // Tela da sessao: base da conversao do cursor e onde fica a borda de "sendo controlado" (desenhada pelo helper).
  function aim(displayId) {
    session.displayId = String(displayId ?? '')
    const r = session.rect = rectOf(session.displayId)
    write(`border ${r.x} ${r.y} ${r.width} ${r.height}`)
  }

  function stop() {
    // O helper so existe durante a sessao: fechar o stdin solta tudo o que estiver apertado e encerra o processo.
    if (child) { try { child.stdin.end() } catch { /* fechado */ } child = null }
    session = null
    if (awake !== null) { powerSaveBlocker.stop(awake); awake = null }
  }

  ipcMain.handle('remote:available', () => available())
  ipcMain.handle('remote:hostname', () => os.hostname())

  // Telas para capturar, com o display do Electron de cada uma.
  ipcMain.handle('remote:displays', async (e) => {
    if (!fromMain(e)) return []
    const sources = await screenSources()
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
    const fresh = !session
    session = { displayId: '', rect: { x: 0, y: 0, width: 1, height: 1 } }
    aim(opts.displayId)
    if (awake === null) awake = powerSaveBlocker.start('prevent-display-sleep')
    // helper() ja nasce relatando o cursor quando ha sessao; numa reconexao, religar repete a posicao atual.
    if (!fresh) write('watch 0')
    write('watch 1')
    if (fresh) write('wake')
    if (opts.device && Notification.isSupported())
      new Notification({ title: 'Controle remoto', body: `${String(opts.device).slice(0, 40)} conectado`, silent: false }).show()
    return true
  })

  ipcMain.handle('remote:display', (e, displayId) => {
    if (!fromMain(e) || !session) return false
    aim(displayId)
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

  return stop
}

module.exports = { registerRemote }
