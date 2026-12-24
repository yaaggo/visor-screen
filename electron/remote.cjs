// Controle remoto do PC (somente a mesma conta; ver docs/controle-remoto.md).
// O renderer recebe os comandos do aparelho pelo RTCDataChannel e repassa aqui; este modulo valida, converte
// coordenadas normalizadas (0..1 na tela capturada) em pixels fisicos e escreve no stdin do visor-input.exe.
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { existsSync } = require('node:fs')
const { writeFile } = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { app, clipboard, dialog, ipcMain, Notification, powerMonitor, powerSaveBlocker, screen } = require('electron')
const files = require('./files.cjs')
const createPc = require('./pc.cjs')
const createAdmin = require('./admin.cjs')
const { screenSources } = require('./screens.cjs')

const bin = (name) => (app.isPackaged ? path.join(process.resourcesPath, 'bin', name) : path.join(__dirname, 'capture-rs', 'target', 'release', name))
const exe = () => bin('visor-input.exe')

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

  let queries = new Map() // id -> resolve, das consultas ao helper
  let nextQuery = 0
  let ownText = null // ultimo texto que o celular pos na area de transferencia (nao volta para ele)

  const fromMain = (e) => e.sender === getWin()?.webContents && e.senderFrame === e.sender.mainFrame

  function helper() {
    if (child && !child.killed && child.exitCode === null) return child
    if (!available()) return null
    try {
      const c = spawn(exe(), [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
      child = c
      c.on('error', () => { if (child === c) child = null })
      c.on('exit', () => {
        if (child !== c) return
        child = null
        for (const done of queries.values()) done(null)
        queries.clear()
      })
      c.stdin.on('error', () => {})
      // Cursor do PC (posicao fisica + forma), so quando muda: vai direto ao renderer, sem polling.
      createInterface({ input: c.stdout }).on('line', (line) => {
        if (line[0] === 'r') return answered(line)
        if (!session) return
        if (line[0] !== 'c') return happened(line)
        const [, px, py, shape] = line.split(' ')
        const at = normal(Number(px), Number(py))
        getWin()?.webContents.send('remote:cursor-move', { ...at, k: shape || 'arrow' })
      })
      if (session) {
        const r = session.rect
        c.stdin.write(`watch 1\nevents 1\nedit ${session.edit ? 1 : 0}\nprivacy ${session.privacy ? 1 : 0}\nborder ${r.x} ${r.y} ${r.width} ${r.height}\n`)
      }
    } catch {
      child = null
    }
    return child
  }

  const write = (line) => { const c = helper(); if (c) c.stdin.write(line + '\n') }

  // Ponto fisico da area de trabalho -> 0..1 na tela da sessao.
  function normal(px, py) {
    const r = session.rect, n = (v) => Math.round(Math.max(-0.05, Math.min(1.05, v)) * 100000) / 100000
    return { x: n((px - r.x) / (r.width - 1)), y: n((py - r.y) / (r.height - 1)) }
  }

  // Consulta ao helper (pc.rs): devolve o JSON da resposta ou null.
  function query(command) {
    const id = String(++nextQuery)
    return new Promise((resolve) => {
      const timer = setTimeout(() => { queries.delete(id); resolve(null) }, 6000)
      queries.set(id, (value) => { clearTimeout(timer); resolve(value) })
      write(`q ${id} ${command}`)
    })
  }
  function answered(line) {
    const [, id] = line.split(' ', 2), done = queries.get(id)
    queries.delete(id)
    try { done?.(JSON.parse(line.slice(3 + id.length))) } catch { done?.(null) }
  }
  const emit = (event) => getWin()?.webContents.send('remote:event', event)

  // Avisos do helper: estado do Windows, area de transferencia e campo de texto com o cursor.
  function happened(line) {
    const [tag, on, ...n] = line.split(' ')
    if (tag === 's') emit({ t: 'state', state: on })
    else if (tag === 'b' && on === '1') void readClip().then((clip) => { if (clip && !(clip.text && clip.text === ownText)) emit({ t: 'clip', ...clip }) })
    else if (tag === 'e') {
      const [x, y, w, h] = n.map(Number)
      const inside = on === '1' && x + w >= session.rect.x && x <= session.rect.x + session.rect.width
      emit({ t: 'edit', on: inside, ...(inside ? { ...normal(x + w / 2, y + h / 2), h: h / session.rect.height } : {}) })
    }
  }

  // O que esta copiado no PC: texto, arquivos ou uma imagem.
  async function readClip() {
    const text = clipboard.readText().slice(0, 100000)
    if (text) return { text }
    const paths = (await query('getfiles')) ?? []
    if (paths.length) return { files: paths.slice(0, 100) }
    return clipboard.readImage().isEmpty() ? null : { image: true }
  }
  // Imagem copiada (ex.: Print Screen) vira um PNG na pasta compartilhada.
  async function clipImage() {
    const image = clipboard.readImage()
    if (image.isEmpty()) throw files.fail('Nada copiado')
    const d = new Date(), two = (v) => String(v).padStart(2, '0')
    const name = `Captura ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.png`
    const file = path.join(files.shared(), name)
    await writeFile(file, image.toPNG())
    return files.stat(file)
  }

  const pc = createPc({ exe, query, getRect: () => session.rect })
  // Avisos de administrador e tela de bloqueio: bytes cifrados entre o celular e o visor-service.
  const admin = createAdmin({ exe: () => bin('visor-service.exe'), emit: (data) => getWin()?.webContents.send('remote:admin-data', data) })
  const battery = () => ({ onBattery: powerMonitor.isOnBatteryPower() })

  // Tudo o que o celular pode pedir alem de mouse e teclado. So com uma sessao aberta.
  const CALLS = {
    windows: () => pc.windows(), shots: () => pc.shots(), win: (a) => pc.win(a),
    apps: () => pc.apps(), icons: (a) => pc.appIcons(a.ids), launch: (a) => pc.launch(a.id), open: (a) => pc.open(a.text),
    status: async () => ({ ...await pc.status(), ...battery() }), kill: (a) => pc.kill(a.name),
    volume: (a) => pc.volume(a), media: (a) => pc.media(a), power: (a) => pc.power(a.op),
    places: () => files.places(), list: (a) => files.list(a.path), recent: () => files.recent(), search: (a) => files.search(a.path, a.text),
    thumbs: (a) => files.thumbs(a.paths), stat: (a) => files.stat(a.path), zip: (a) => files.zip(a.paths),
    rename: (a) => files.rename(a.path, a.name), mkdir: (a) => files.mkdir(a.path, a.name), trash: (a) => files.trash(a.paths),
    openfile: (a) => files.open(a.path), reveal: (a) => files.reveal(a.path),
    put: (a) => files.receive(a), write: (a) => files.write(a.id, a.at, a.data), putdone: (a) => files.finish(a.id), putcancel: (a) => files.cancel(a.id),
    read: (a) => files.read(a.path, a.at, a.length),
    clip: async () => { const c = await readClip(); return c?.files ? { files: await files.outgoing(c.files) } : c },
    clipfiles: async (a) => { for (const p of a.paths) await files.stat(p); return query('setfiles ' + a.paths.map((p) => path.normalize(p)).join('\t')) },
    clipimage: () => clipImage(),
    adminstatus: () => admin.status(), adminsetup: (a) => admin.setup(a.key, a.name), adminopen: (a) => admin.open(a.hello),
    adminforget: (a) => admin.forget(a.key), adminoff: () => admin.remove(),
    cancelall: () => { files.cleanZips(); return files.cancelAll() },
  }
  ipcMain.handle('remote:pc', async (e, name, args) => {
    // Sem sessao, so limpar o que ficou pela metade e ver ou tirar o acesso dado aos celulares.
    if (!fromMain(e) || !Object.hasOwn(CALLS, name) || (!session && !['cancelall', 'adminstatus', 'adminforget', 'adminoff'].includes(name))) return { error: 'Sem sessão' }
    try { return { value: await CALLS[name](args ?? {}) } } catch (err) {
      if (!err?.shown) console.warn('[visor] remote', name, err?.message)
      return { error: files.message(err) }
    }
  })
  ipcMain.on('remote:admin-send', (e, data) => { if (!fromMain(e) || !session) return; if (data) admin.send(data); else admin.close() })
  ipcMain.handle('remote:macs', (e) => (fromMain(e) ? pc.macs() : []))
  ipcMain.on('remote:edit', (e, on) => { if (fromMain(e) && session) { session.edit = !!on; write('edit ' + (on ? 1 : 0)) } })
  ipcMain.on('remote:privacy', (e, on) => { if (fromMain(e) && session) { session.privacy = !!on; write('privacy ' + (on ? 1 : 0)) } })

  // ---------- do PC para o celular (escolha feita no PC: vale sem sessao, espera o celular conectar) ----------
  ipcMain.handle('remote:pick', async (e) => {
    if (!fromMain(e)) return []
    const r = await dialog.showOpenDialog(getWin(), { title: 'Enviar para o celular', properties: ['openFile', 'multiSelections'] })
    return r.canceled ? [] : files.outgoing(r.filePaths)
  })
  ipcMain.handle('remote:describe', (e, paths) => (fromMain(e) && Array.isArray(paths) ? files.outgoing(paths.filter((p) => typeof p === 'string')) : []))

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
    for (const done of queries.values()) done(null)
    queries.clear()
    pc.stop()
    admin.close()
    session = null
    ownText = null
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
    const at = (d) => { const r = rectOf(d.id); return { x: r.x, y: r.y } }
    return sources.map((s, i) => {
      const d = displays.find((x) => String(x.id) === String(s.display_id)) ?? displays[i] ?? displays[0]
      const size = d ? { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) } : {}
      return { sourceId: s.id, displayId: String(d?.id ?? s.display_id), name: `Tela ${i + 1}`, primary: d?.id === primary, ...size, ...(d && at(d)) }
    })
  })

  ipcMain.handle('remote:session', (e, opts) => {
    if (!fromMain(e)) return false
    if (!opts) { stop(); return true }
    if (!available()) return false
    const fresh = !session
    session = { displayId: '', rect: { x: 0, y: 0, width: 1, height: 1 }, edit: false, privacy: !fresh && session.privacy }
    aim(opts.displayId)
    if (awake === null) awake = powerSaveBlocker.start('prevent-display-sleep')
    // helper() ja nasce relatando o cursor quando ha sessao; numa reconexao, religar repete a posicao atual.
    if (!fresh) write('watch 0\nevents 0')
    write('watch 1')
    // O helper precisa de um ciclo desligado (180 ms) para repetir o estado ao aparelho que voltou.
    setTimeout(() => { if (session) write('events 1') }, fresh ? 0 : 400)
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
    if (typeof text === 'string') { ownText = text.slice(0, 100000); clipboard.writeText(ownText); return true }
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

  // "Enviar para > Celular (Visor)" no Explorador (background.cjs): o renderer entrega ou espera o celular.
  stop.send = async (paths) => {
    const list = await files.outgoing(paths)
    if (!list.length) return
    getWin()?.webContents.send('remote:send', list)
    if (!session && Notification.isSupported())
      new Notification({ title: 'Visor', body: `${list.length === 1 ? list[0].name : list.length + ' arquivos'} · vai quando o celular conectar` }).show()
  }
  return stop
}

module.exports = { registerRemote }
