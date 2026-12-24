// Arquivos do PC para o controle remoto (ver docs/controle-remoto.md): listar, buscar, miniaturas, enviar e receber em
// partes. Quem chama e o remote.cjs, so com uma sessao aberta. Nada e sobrescrito e apagar vai para a Lixeira.
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, nativeImage, shell } = require('electron')

const MAX_LIST = 3000
const MAX_FOUND = 200
const SEARCH_MS = 4000
const HIDDEN = /^(\.|~\$|\$recycle\.bin$|system volume information$|desktop\.ini$|thumbs\.db$|ntuser|appdata$|config\.msi$|recovery$|hiberfil\.sys$|pagefile\.sys$|swapfile\.sys$|dumpstack)/i
const SKIP = /^(node_modules|windows|program files|program files \(x86\)|programdata|\$)/i
const THUMB = /\.(jpe?g|png|gif|bmp|webp|heic|avif|tiff?|mp4|mov|mkv|webm|avi|m4v|pdf|psd)$/i
const PART = '.visor-parte'

const ERRORS = { EACCES: 'Sem permissão', EPERM: 'Sem permissão', ENOENT: 'Não encontrado', ENOSPC: 'Sem espaço no PC', EBUSY: 'Arquivo em uso', EEXIST: 'Já existe' }
const fail = (text) => Object.assign(new Error(text), { shown: true })
const message = (err) => (err?.shown ? err.message : ERRORS[err?.code] ?? 'Não deu certo')

function full(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) throw fail('Não encontrado')
  return path.normalize(p)
}
// Nome sem pasta e sem o que o Windows nao aceita.
function clean(name) {
  const n = path.basename(String(name ?? '').replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/\\/g, '/')).replace(/[. ]+$/, '').slice(0, 200)
  return !n || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n) ? '_' + n : n
}
// "foto.jpg" ocupado vira "foto (2).jpg".
function free(dir, name) {
  const { name: stem, ext } = path.parse(name)
  for (let n = 1; ; n++) {
    const file = path.join(dir, n === 1 ? name : `${stem} (${n})${ext}`)
    if (!fs.existsSync(file) && !fs.existsSync(file + PART)) return file
  }
}
const entry = (name, stat, dir) => ({ name, dir, size: dir ? 0 : stat.size, at: Math.round(stat.mtimeMs) })

const shared = () => { const dir = path.join(app.getPath('downloads'), 'Visor'); fs.mkdirSync(dir, { recursive: true }); return dir }

async function places() {
  const known = [['desktop', 'Área de trabalho'], ['downloads', 'Downloads'], ['documents', 'Documentos'], ['pictures', 'Imagens'], ['videos', 'Vídeos'], ['music', 'Músicas']]
    .map(([id, name]) => { try { return { kind: id, name, path: app.getPath(id) } } catch { return null } })
    .filter((p) => p && fs.existsSync(p.path))
  const letters = [...'CDEFGHIJKLMNOPQRSTUVWXYZAB'].map(async (l) => {
    const root = l + ':\\'
    // Unidade de rede fora do ar pode levar dezenas de segundos para responder.
    const s = await Promise.race([fs.promises.statfs(root).catch(() => null), new Promise((r) => setTimeout(r, 700, null))])
    return s && { kind: 'drive', name: 'Disco ' + l, path: root, free: s.bavail * s.bsize, total: s.blocks * s.bsize }
  })
  return [...known, ...(await Promise.all(letters)).filter(Boolean)]
}

async function describe(dir, names) {
  const out = []
  for (let i = 0; i < names.length; i += 64) {
    out.push(...await Promise.all(names.slice(i, i + 64).map(async (name) => {
      const stat = await fs.promises.stat(path.join(dir, name)).catch(() => null)
      return stat && entry(name, stat, stat.isDirectory())
    })))
  }
  return out.filter(Boolean)
}

async function list(p) {
  const dir = full(p)
  const names = (await fs.promises.readdir(dir)).filter((n) => !HIDDEN.test(n) && !n.endsWith(PART))
  const up = path.dirname(dir)
  return { path: dir, parent: up === dir ? null : up, items: await describe(dir, names.slice(0, MAX_LIST)), more: Math.max(0, names.length - MAX_LIST) }
}

// Os documentos abertos por ultimo no Windows (atalhos da pasta Recent).
async function recent() {
  const dir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Recent')
  const links = (await describe(dir, (await fs.promises.readdir(dir)).filter((n) => /\.lnk$/i.test(n)))).sort((a, b) => b.at - a.at).slice(0, 80)
  const seen = new Set(), items = []
  for (const link of links) {
    let target
    try { target = shell.readShortcutLink(path.join(dir, link.name)).target } catch { continue }
    if (!target || seen.has(target) || target.startsWith('\\\\')) continue
    seen.add(target)
    const stat = await fs.promises.stat(target).catch(() => null)
    if (stat?.isFile()) items.push({ ...entry(path.basename(target), stat, false), path: target })
    if (items.length === 40) break
  }
  return { path: null, parent: null, items, more: 0 }
}

async function search(p, text) {
  const root = p ? full(p) : os.homedir(), q = plain(String(text ?? '').trim()), end = Date.now() + SEARCH_MS
  if (q.length < 2) return { items: [] }
  const queue = [root], found = []
  while (queue.length && found.length < MAX_FOUND && Date.now() < end) {
    const dir = queue.shift()
    const items = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const item of items) {
      if (HIDDEN.test(item.name) || item.name.endsWith(PART)) continue
      const file = path.join(dir, item.name)
      if (item.isDirectory() && !SKIP.test(item.name)) queue.push(file)
      if (!plain(item.name).includes(q)) continue
      const stat = await fs.promises.stat(file).catch(() => null)
      if (stat) found.push({ ...entry(item.name, stat, stat.isDirectory()), path: file })
      if (found.length === MAX_FOUND) break
    }
  }
  return { items: found }
}
const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

async function thumbs(paths) {
  const out = {}
  await Promise.all((Array.isArray(paths) ? paths : []).slice(0, 24).map(async (p) => {
    try {
      const file = full(p)
      if (!THUMB.test(file)) return
      const image = await nativeImage.createThumbnailFromPath(file, { width: 112, height: 112 })
      out[p] = 'data:image/jpeg;base64,' + image.toJPEG(68).toString('base64')
    } catch { /* sem miniatura: a lista mostra o icone do tipo */ }
  }))
  return out
}

// ---------- celular -> PC ----------
// O arquivo cresce ao lado do destino com outra extensao e so ganha o nome final completo; `at` permite continuar
// de onde parou depois de uma queda.
const incoming = new Map() // id -> { file, part, handle, at, size, busy }

async function receive({ id, name, size, dir }) {
  const open = incoming.get(id)
  if (open) { await open.busy; return { at: open.at } }
  if (typeof id !== 'string' || !(size >= 0)) throw fail('Não deu certo')
  const folder = dir ? full(dir) : shared()
  const disk = await fs.promises.statfs(folder)
  if (disk.bavail * disk.bsize < size + 50e6) throw fail('Sem espaço no PC')
  const file = free(folder, clean(name))
  const item = { file, part: file + PART, at: 0, size, busy: Promise.resolve() }
  incoming.set(id, item)
  try { item.handle = await fs.promises.open(item.part, 'wx') } catch (err) { incoming.delete(id); throw err }
  return { at: 0 }
}

// Parte fora de ordem (sobra de uma conexao anterior) e ignorada; devolve ate onde o arquivo esta gravado.
function write(id, at, data) {
  const item = incoming.get(id)
  if (!item) return Promise.reject(fail('Envio cancelado'))
  item.busy = item.busy.catch(() => {}).then(async () => {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data
    if (at !== item.at || !(bytes instanceof Uint8Array) || at + bytes.byteLength > item.size) return
    await item.handle.write(bytes, 0, bytes.byteLength, at)
    item.at += bytes.byteLength
  })
  return item.busy.then(() => item.at)
}

async function finish(id) {
  const item = incoming.get(id)
  if (!item) throw fail('Envio cancelado')
  await item.busy
  if (item.at !== item.size) throw fail('Arquivo incompleto')
  incoming.delete(id)
  await item.handle.close()
  if (fs.existsSync(item.file)) item.file = free(path.dirname(item.file), path.basename(item.file))
  await fs.promises.rename(item.part, item.file)
  return { path: item.file, name: path.basename(item.file) }
}

async function cancel(id) {
  const item = incoming.get(id)
  if (!item) return true
  incoming.delete(id)
  await item.busy.catch(() => {})
  await item.handle?.close().catch(() => {})
  await fs.promises.rm(item.part, { force: true }).catch(() => {})
  return true
}
const cancelAll = () => Promise.all([...incoming.keys()].map(cancel))

// ---------- PC -> celular ----------

const reading = new Map() // caminho -> { handle, timer }
async function read(p, at, length) {
  const file = full(p)
  let r = reading.get(file)
  if (!r) {
    r = { handle: fs.promises.open(file, 'r') }
    reading.set(file, r)
    r.handle.catch(() => reading.delete(file))
  }
  clearTimeout(r.timer)
  // Fechado quando ninguem le ha 5 s: arquivo aberto nao pode ser movido nem apagado no Windows.
  r.timer = setTimeout(() => { reading.delete(file); r.handle.then((h) => h.close()).catch(() => {}) }, 5000)
  const handle = await r.handle
  const buffer = Buffer.allocUnsafe(Math.min(1 << 20, Math.max(0, length | 0)))
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, at)
  return buffer.subarray(0, bytesRead)
}

async function stat(p) {
  const file = full(p), s = await fs.promises.stat(file)
  return { path: file, ...entry(path.basename(file), s, s.isDirectory()) }
}

// Pastas (ou varios itens juntos) viram um .zip temporario com o tar do proprio Windows.
const zips = new Set()
async function zip(paths) {
  const items = paths.map(full)
  const dir = path.dirname(items[0])
  if (items.some((p) => path.dirname(p) !== dir || p === dir)) throw fail('Escolha itens da mesma pasta')
  const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'visor-zip-'))
  zips.add(folder)
  const out = path.join(folder, (items.length === 1 ? path.basename(items[0]) : path.basename(dir) || 'Arquivos') + '.zip')
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  // './' na frente: um nome que comece com '-' nao pode virar opcao.
  await new Promise((resolve, reject) => execFile(tar, ['-a', '-c', '-f', out, '-C', dir, ...items.map((p) => './' + path.basename(p))], { windowsHide: true }, (err) => (err ? reject(fail('Não deu para compactar')) : resolve())))
  return stat(out)
}
const cleanZips = () => { for (const dir of zips) { zips.delete(dir); fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}) } }

// Arquivos escolhidos no PC para mandar ao celular; pastas vao compactadas.
async function outgoing(paths) {
  const out = []
  for (const p of paths.slice(0, 100)) {
    const s = await stat(p).catch(() => null)
    if (s) out.push(s.dir ? await zip([p]) : s)
  }
  return out
}

// ---------- organizar ----------

async function rename(p, name) {
  const from = full(p), to = path.join(path.dirname(from), clean(name))
  if (to.toLowerCase() !== from.toLowerCase() && fs.existsSync(to)) throw fail('Já existe')
  await fs.promises.rename(from, to)
  return stat(to)
}
async function mkdir(dir, name) {
  const target = path.join(full(dir), clean(name))
  await fs.promises.mkdir(target)
  return stat(target)
}
async function trash(paths) {
  for (const p of paths.slice(0, 200)) {
    const file = full(p)
    if (path.dirname(file) === file) throw fail('Sem permissão')
    await shell.trashItem(file)
  }
  return true
}
async function open(p) {
  const error = await shell.openPath(full(p))
  if (error) throw fail('O PC não abriu')
  return true
}
const reveal = (p) => { shell.showItemInFolder(full(p)); return true }

module.exports = { places, list, recent, search, thumbs, receive, write, finish, cancel, cancelAll, read, stat, zip, cleanZips, outgoing, rename, mkdir, trash, open, reveal, message, fail, shared }
