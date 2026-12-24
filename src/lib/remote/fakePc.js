// PC de mentira para #/remoto-teste e tests/browser: mesmas respostas de electron/remote.cjs, com tudo em memoria.
import { newIdentity, publicOf } from './admin.js'

// visor-service de mentira: mesmo protocolo de electron/capture-rs/src/secure.rs, com uma tela de bloqueio desenhada aqui.
function fakeService(emit) {
  const service = newIdentity(), sub = crypto.subtle, utf8 = new TextEncoder()
  const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length } return o }
  const st = { phones: new Set(), lines: [], secure: false, typed: '', refuse: false }
  let open, seal, inn, out, view
  const nonce = (n) => { const iv = new Uint8Array(12); new DataView(iv.buffer).setBigUint64(4, BigInt(n)); return iv }
  const say = async (kind, data) => { const iv = nonce(out++); emit(new Uint8Array(await sub.encrypt({ name: 'AES-GCM', iv }, seal, cat(Uint8Array.of(kind), data)))) }
  const paint = async () => {
    if (!view || !st.secure) return
    const c = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 }), g = c.getContext('2d')
    g.fillStyle = '#20262c'; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#fff'; g.textAlign = 'center'
    g.font = '600 34px system-ui'; g.fillText('Yago', 640, 330); g.fillStyle = '#ffffff22'; g.fillRect(480, 370, 320, 48)
    g.fillStyle = '#fff'; g.font = '26px system-ui'; g.fillText('\u2022'.repeat(st.typed.length) || 'Senha', 640, 402)
    const jpeg = new Uint8Array(await (await new Promise((f) => c.toBlob(f, 'image/jpeg', .8))).arrayBuffer())
    await say(1, cat(Uint8Array.of(0, 5, 208, 2), jpeg)) // 1280 x 720
  }
  return {
    st,
    setSecure(on) { st.secure = on; if (seal) void say(2, utf8.encode(on ? 'secure' : 'normal')).then(paint) },
    async open(hello) {
      const phone = hello.slice(0, 65), hex = [...phone].map((b) => b.toString(16).padStart(2, '0')).join('')
      if (!st.phones.has(hex)) throw new Error('Este celular não está autorizado')
      const mine = await service, once = await newIdentity(), reply = cat(await publicOf(mine), await publicOf(once))
      const other = await sub.importKey('raw', phone, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
      const bits = async (k) => new Uint8Array(await sub.deriveBits({ name: 'ECDH', public: other }, k.privateKey, 256))
      const base = await sub.importKey('raw', cat(await bits(mine), await bits(once)), 'HKDF', false, ['deriveKey'])
      const salt = await sub.digest('SHA-256', cat(hello, reply))
      const key = (info, use) => sub.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8.encode(info) }, base, { name: 'AES-GCM', length: 256 }, false, [use])
      open = await key('visor-admin phone', 'decrypt'); seal = await key('visor-admin service', 'encrypt')
      inn = out = 0; view = false
      return reply
    },
    async send(data) {
      if (!data) { seal = open = null; return }
      const line = new TextDecoder().decode(await sub.decrypt({ name: 'AES-GCM', iv: nonce(inn++) }, open, data))
      st.lines.push(line)
      if (line.startsWith('view')) { view = line !== 'view 0'; await say(2, utf8.encode(st.secure ? 'secure' : 'normal')); await paint() }
      if (line.startsWith('text ')) { st.typed += line.slice(5); await paint() }
    },
  }
}

export function createFakePc() {
  const now = Date.now(), H = 3600e3, home = 'C:\\Users\\teste'
  const text = (s) => new TextEncoder().encode(s)
  const tree = new Map() // caminho -> { dir, at, data }
  const folder = (path, at = now) => tree.set(path, { dir: true, at })
  const file = (path, data, at = now) => tree.set(path, { dir: false, at, data: typeof data === 'number' ? Uint8Array.from({ length: data }, (_, i) => i * 31 + (i >> 8)) : text(data) })
  for (const p of ['Desktop', 'Downloads', 'Documents', 'Pictures', 'Videos', 'Music', 'Downloads\\Visor', 'Documents\\Contratos', 'Documents\\Faculdade']) folder(home + '\\' + p, now - H * 30)
  file(home + '\\Documents\\Orçamento 2026 com um nome bem comprido para testar a linha.xlsx', 48_200, now - H * 2)
  file(home + '\\Documents\\relatório.pdf', 1_240_000, now - H * 50)
  file(home + '\\Documents\\notas.txt', 'olá do PC', now - 9e5)
  file(home + '\\Documents\\Contratos\\aluguel.docx', 88_000, now - H * 900)
  file(home + '\\Pictures\\praia.jpg', 640_000, now - H * 20)
  file(home + '\\Videos\\clipe.mp4', 9_500_000, now - H * 3)
  const name = (p) => p.split('\\').pop()
  const entry = (p) => { const f = tree.get(p); return { name: name(p), dir: f.dir, size: f.data?.length ?? 0, at: f.at, path: p } }
  const inside = (dir) => [...tree.keys()].filter((p) => p.startsWith(dir + '\\') && !p.slice(dir.length + 1).includes('\\'))
  const need = (p) => { if (!tree.has(p)) throw new Error('Não encontrado'); return tree.get(p) }
  const pic = (hue, w = 160, h = 100) => { const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), g = c.getContext('2d'); g.fillStyle = `hsl(0 0% ${hue}%)`; g.fillRect(0, 0, w, h); g.fillStyle = '#ffffff55'; g.fillRect(w * .1, h * .2, w * .5, h * .12); g.fillRect(w * .1, h * .45, w * .7, h * .08); return c.toDataURL('image/jpeg', .7) }
  const windows = [['Bloco de notas', 'notepad'], ['Orçamento 2026 - Excel', 'EXCEL'], ['YouTube - um vídeo com título muito comprido mesmo - Brave', 'brave'], ['Downloads', 'explorer'], ['Spotify', 'Spotify']]
    .map(([title, app], i) => ({ id: 100 + i, pid: 10 + i, title, app, icon: pic(30 + i * 12, 32, 32), min: i === 4, max: i === 1, front: i === 0, own: false }))
  const apps = ['Bloco de notas', 'Calculadora', 'Brave', 'Discord', 'Excel', 'Explorador de Arquivos', 'Paint', 'Photoshop', 'Spotify', 'Steam', 'Visual Studio Code', 'Word', ...Array.from({ length: 60 }, (_, i) => 'Programa ' + (i + 1))].map((n) => ({ id: 'app.' + n, name: n }))
  const puts = new Map(), events = new Set(), senders = new Set()
  const st = { log: [], volume: { level: 42, mute: false }, playing: true, pos: 61_000, clipFiles: [], tree, puts, windows, emit: (e) => { for (const f of events) f(e) }, send: (files) => { for (const f of senders) f(files) }, slow: 0 }
  const datas = new Set(), service = fakeService((d) => { for (const f of datas) f(d) })
  let sending = Promise.resolve()
  st.service = service
  const calls = {
    adminstatus: () => ({ available: true, on: service.st.phones.size > 0, version: 1, phones: [...service.st.phones] }),
    adminsetup: async ({ key }) => { await new Promise((f) => setTimeout(f, st.slowSetup ?? 50)); if (service.st.refuse) throw new Error('Recusado no PC'); service.st.phones.add(key); return true },
    adminopen: ({ hello }) => service.open(hello), adminforget: ({ key }) => service.st.phones.delete(key), adminoff: () => { service.st.phones.clear(); return true },
    windows: () => windows.map((w) => ({ ...w })), shots: () => Object.fromEntries(windows.filter((w) => !w.min).map((w, i) => [w.id, pic(14 + i * 9, 320, 200)])),
    win: ({ op, id }) => {
      if (op === 'close') windows.splice(windows.findIndex((w) => w.id === id), 1)
      else if (op === 'focus') for (const w of windows) w.front = w.id === id
      else if (op === 'min') windows.find((w) => w.id === id).min = true
      return true
    },
    apps: () => apps, icons: ({ ids }) => Object.fromEntries(ids.map((id, i) => [id, pic(25 + i * 6, 48, 48)])), launch: () => true, open: () => true,
    status: () => ({ cpu: 23, mem: { used: 11.2e9, total: 16e9 }, uptime: 95_000, onBattery: false, procs: [['brave', 2.1e9, 6.4, 24], ['Discord', 640e6, 1.2, 6], ['EXCEL', 310e6, 0, 1], ['explorer', 180e6, .3, 1, true]].map(([n, mem, cpu, count, locked]) => ({ name: n, exe: n + '.exe', mem, cpu, count, locked: !!locked })) }),
    kill: () => true, power: () => true,
    volume: (a) => { if (a.level != null) st.volume.level = a.level; if (a.mute != null) st.volume.mute = a.mute; return { ...st.volume } },
    media: (a) => { if (a.op === 'play') st.playing = !st.playing; if (a.op === 'seek') st.pos = a.at; return a.op ? true : { title: 'Uma música com título longo de verdade', artist: 'Artista', app: 'Spotify', playing: st.playing, pos: st.pos, dur: 214_000, seek: true } },
    places: () => [...[['desktop', 'Área de trabalho', 'Desktop'], ['downloads', 'Downloads', 'Downloads'], ['documents', 'Documentos', 'Documents'], ['pictures', 'Imagens', 'Pictures'], ['videos', 'Vídeos', 'Videos'], ['music', 'Músicas', 'Music']].map(([kind, n, p]) => ({ kind, name: n, path: home + '\\' + p })),
      { kind: 'drive', name: 'Disco C', path: 'C:\\', free: 120e9, total: 512e9 }],
    list: ({ path }) => { need(path); return { path, parent: path.slice(0, path.lastIndexOf('\\')), items: inside(path).map(entry).map(({ path: _, ...i }) => i), more: 0 } },
    recent: () => ({ path: null, items: [...tree.keys()].filter((p) => !tree.get(p).dir).map(entry) }),
    search: ({ text: q }) => ({ items: [...tree.keys()].filter((p) => name(p).toLowerCase().includes(q.toLowerCase())).map(entry) }),
    thumbs: ({ paths }) => Object.fromEntries(paths.filter((p) => /jpg|mp4/.test(p)).map((p) => [p, pic(45, 112, 112)])),
    stat: ({ path }) => { need(path); return entry(path) },
    zip: ({ paths }) => { const p = home + '\\' + name(paths[0]) + '.zip'; file(p, 2_000_000); return entry(p) },
    rename: ({ path, name: n }) => { const f = need(path), to = path.slice(0, path.lastIndexOf('\\') + 1) + n; tree.delete(path); tree.set(to, f); return entry(to) },
    mkdir: ({ path, name: n }) => { folder(path + '\\' + n); return entry(path + '\\' + n) },
    trash: ({ paths }) => { for (const p of paths) tree.delete(p); return true }, openfile: () => true, reveal: () => true,
    put: ({ id, name: n, size, dir }) => { if (!puts.has(id)) puts.set(id, { name: n, size, dir: dir ?? home + '\\Downloads\\Visor', data: new Uint8Array(size), at: 0 }); return { at: puts.get(id).at } },
    write: ({ id, at, data }) => { const p = puts.get(id); if (!p) throw new Error('Envio cancelado'); if (at === p.at) { p.data.set(data, at); p.at += data.length } return p.at },
    putdone: ({ id }) => { const p = puts.get(id), path = p.dir + '\\' + p.name; puts.delete(id); tree.set(path, { dir: false, at: Date.now(), data: p.data }); return { path, name: p.name } },
    putcancel: ({ id }) => puts.delete(id), read: ({ path, at, length }) => need(path).data.slice(at, at + length),
    clip: () => (st.clipFiles.length ? { files: st.clipFiles.map(entry) } : null), clipfiles: ({ paths }) => { st.clipFiles = paths; return true }, clipimage: () => entry(home + '\\Pictures\\praia.jpg'),
    cancelall: () => { puts.clear(); return true },
  }
  return {
    st, home,
    api: {
      pc: async (method, args) => {
        if (method !== 'write' && method !== 'read') st.log.push([method, args])
        if (st.slow) await new Promise((r) => setTimeout(r, st.slow))
        try { return { value: structuredClone(await calls[method](args ?? {})) } } catch (e) { return { error: e.message } }
      },
      adminSend: (d) => { sending = sending.then(() => service.send(d)).catch(() => { for (const f of datas) f(null) }) }, onAdminData: (fn) => { datas.add(fn); return () => datas.delete(fn) },
      macs: async () => ['aa:bb:cc:dd:ee:ff'], edit: (on) => st.log.push(['edit', on]), privacy: (on) => st.log.push(['privacy', on]),
      onEvent: (fn) => { events.add(fn); return () => events.delete(fn) }, onSend: (fn) => { senders.add(fn); return () => senders.delete(fn) },
    },
  }
}
