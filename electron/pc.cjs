// O PC visto pelo celular (ver docs/controle-remoto.md): janelas, programas, som, desempenho e energia. As consultas ao
// Windows passam pelo visor-input.exe (query); aqui ficam icones, miniaturas e o que o Electron ja sabe fazer.
const { execFile, spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const os = require('node:os')
const path = require('node:path')
const { app, nativeImage, shell } = require('electron')
const { fail } = require('./files.cjs')

const int = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)))
const system = (name) => path.join(process.env.SystemRoot || 'C:\\Windows', name)

module.exports = function createPc({ exe, query, getRect }) {
  // ---------- janelas ----------
  const icons = new Map()
  const fileIcon = (file) => {
    if (!file) return null
    if (!icons.has(file)) icons.set(file, app.getFileIcon(file, { size: 'normal' }).then((i) => (i.isEmpty() ? null : i.toDataURL())).catch(() => null))
    return icons.get(file)
  }
  async function windows() {
    const list = (await query('windows')) ?? []
    return Promise.all(list.map(async ({ exe: file, pid, ...w }) => ({ ...w, app: path.basename(file, '.exe'), icon: await fileIcon(file), own: pid === process.pid })))
  }
  // Miniaturas a parte: a lista nao espera por elas.
  async function shots() {
    const list = ((await query('windows')) ?? []).filter((w) => !w.min).slice(0, 24)
    const taken = await Promise.all(list.map((w) => query('shot ' + w.id)))
    const out = {}
    taken.forEach((s, i) => { if (s) out[list[i].id] = 'data:image/jpeg;base64,' + nativeImage.createFromBitmap(opaque(Buffer.from(s.d, 'base64')), { width: s.w, height: s.h }).toJPEG(66).toString('base64') })
    return out
  }
  // O GDI deixa o canal alfa em zero, que viraria uma imagem transparente.
  const opaque = (pixels) => { for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255; return pixels }
  async function win({ op, id }) {
    if (!['focus', 'close', 'min', 'max', 'here'].includes(op) || !Number.isSafeInteger(id)) return false
    const r = getRect()
    return query(op === 'here' ? `here ${id} ${r.x} ${r.y} ${r.width} ${r.height}` : `${op} ${id}`)
  }

  // ---------- programas instalados ----------
  // `visor-input apps` lista o menu Iniciar e fica aberto respondendo pelos icones pedidos.
  let start = null // { child, list, names, icons, waiting }
  function apps() {
    if (start) return start.list
    const child = spawn(exe(), ['apps'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    const me = start = { child, names: new Map(), icons: new Map(), waiting: new Map() }
    child.stdin.on('error', () => {})
    me.list = new Promise((resolve, reject) => {
      const gone = () => { if (start === me) start = null; for (const done of me.waiting.values()) done(null); reject(fail('Sem a lista de programas')) }
      child.on('error', gone)
      child.on('exit', gone)
      createInterface({ input: child.stdout }).on('line', (line) => {
        const tab = line.indexOf('\t'), id = line.slice(2, tab < 0 ? undefined : tab), value = line.slice(tab + 1)
        if (line[0] === 'i') {
          const pixels = Buffer.from(value, 'base64')
          const icon = pixels.length === 48 * 48 * 4 ? nativeImage.createFromBitmap(pixels, { width: 48, height: 48 }).toDataURL() : null
          me.icons.set(id, icon)
          me.waiting.get(id)?.(icon)
          me.waiting.delete(id)
        } else if (id) me.names.set(id, value)
        // Desinstaladores, sites e ajuda ficam no fim do menu Iniciar e so atrapalham a busca.
        else resolve([...me.names].filter(([key, name]) => !/^https?:/i.test(key) && !/\.(url|html?|chm|txt|pdf|rtf)$/i.test(key) && !/uninstall|desinstalar/i.test(name))
          .map(([key, name]) => ({ id: key, name })).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')))
      })
    })
    me.list.catch(() => {})
    return me.list
  }
  async function appIcons(ids) {
    await apps()
    const me = start, out = {}
    await Promise.all((Array.isArray(ids) ? ids : []).slice(0, 40).map(async (id) => {
      if (!me?.names.has(id)) return
      if (!me.icons.has(id)) me.icons.set(id, new Promise((resolve) => { me.waiting.set(id, resolve); me.child.stdin.write(id + '\n') }))
      out[id] = await me.icons.get(id)
    }))
    return out
  }
  async function launch(id) {
    await apps()
    if (!start?.names.has(id)) throw fail('Não encontrado')
    spawn(system('explorer.exe'), ['shell:AppsFolder\\' + id], { detached: true, stdio: 'ignore' }).unref()
    return true
  }
  // Endereco abre no navegador do PC; outro texto vira busca.
  async function open(text) {
    const s = String(text ?? '').trim().slice(0, 2000)
    if (!s) return false
    const url = /^https?:\/\//i.test(s) ? s : /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s) ? 'https://' + s : 'https://www.google.com/search?q=' + encodeURIComponent(s)
    await shell.openExternal(new URL(url).href)
    return true
  }

  // ---------- desempenho ----------
  let lastCpu = null, lastProcs = null
  const cpuTimes = () => os.cpus().reduce((t, c) => { const all = Object.values(c.times).reduce((a, b) => a + b, 0); return { all: t.all + all, idle: t.idle + c.times.idle } }, { all: 0, idle: 0 })
  async function status() {
    const cpu = cpuTimes(), was = lastCpu
    lastCpu = cpu
    const total = os.totalmem(), now = Date.now()
    const procs = (await query('procs')) ?? []
    const before = lastProcs
    lastProcs = { at: now, map: new Map(procs.map(([pid, , ms]) => [pid, ms])) }
    // Um navegador tem dezenas de processos: somados pelo nome, como no Gerenciador de Tarefas.
    const groups = new Map()
    for (const [pid, name, ms, bytes] of procs) {
      const g = groups.get(name) ?? { name: name.replace(/\.exe$/i, ''), exe: name, count: 0, mem: 0, cpu: 0 }
      g.count++
      g.mem += bytes
      if (before?.map.has(pid)) g.cpu += Math.max(0, ms - before.map.get(pid)) / Math.max(1, now - before.at) / os.cpus().length * 100
      groups.set(name, g)
    }
    return {
      cpu: was && cpu.all > was.all ? Math.round(100 * (1 - (cpu.idle - was.idle) / (cpu.all - was.all))) : null,
      mem: { used: total - os.freemem(), total }, uptime: os.uptime(),
      procs: [...groups.values()].sort((a, b) => b.mem - a.mem).slice(0, 40).map((g) => ({ ...g, cpu: Math.round(g.cpu * 10) / 10, locked: OWN.test(g.exe) })),
    }
  }
  // Encerrar o proprio Visor ou o shell do Windows cortaria o acesso.
  const OWN = /^(visor|electron|visor-input|visor-capture|visor-audio|explorer|dwm|sihost|ctfmon|svchost)\.exe$/i
  async function kill(name) {
    if (typeof name !== 'string' || OWN.test(name)) return false
    const pids = ((await query('procs')) ?? []).filter((p) => p[1] === name).map((p) => p[0])
    const done = await Promise.all(pids.map((pid) => query('kill ' + pid)))
    return done.some(Boolean)
  }

  // ---------- som e energia ----------
  const volume = ({ level, mute } = {}) => query(`volume ${level == null ? -1 : int(level, 0, 100)} ${mute == null ? -1 : mute ? 1 : 0}`)
  const media = ({ op, at } = {}) => query(op === 'seek' ? `media seek ${int(at, 0, 864e5)}` : 'media ' + (['play', 'next', 'prev'].includes(op) ? op : 'get'))
  async function power(op) {
    if (op === 'sleep' || op === 'screenoff') return query(op)
    const flag = { restart: '/r', shutdown: '/s' }[op]
    if (!flag) return false
    // 3 s: tempo de a resposta chegar ao celular.
    execFile(system('System32\\shutdown.exe'), [flag, '/t', '3'], { windowsHide: true }, () => {})
    return true
  }

  // Para ligar o PC pela rede depois (Wake-on-LAN): o celular guarda os enderecos.
  const macs = () => [...new Set(Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === 'IPv4' && !/^00:00:00/.test(i.mac)).map((i) => i.mac))].slice(0, 4)

  function stop() {
    start?.child.kill()
    start = null
    lastCpu = lastProcs = null
  }
  return { windows, shots, win, apps, appIcons, launch, open, status, kill, volume, media, power, macs, stop }
}
