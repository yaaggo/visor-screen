// O que este aparelho sabe fazer: guardar arquivos, compartilhar, area de transferencia, teclado, girar, vibrar.
// App Android: window.VisorNative (MainActivity.java). Navegador e desktop: APIs da web.
const app = window.VisorNative
export const isApp = !!app?.fileOpen

const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime', avi: 'video/x-msvideo',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac',
  pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain', csv: 'text/csv', json: 'application/json', apk: 'application/vnd.android.package-archive',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
export const extOf = (name) => (/\.([^.]+)$/.exec(name)?.[1] ?? '').toLowerCase()
export const typeOf = (name) => TYPES[extOf(name)] ?? 'application/octet-stream'

function toBase64(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
function fromBase64(text) {
  const s = atob(text), out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

// ---------- receber ----------
// Destino de um arquivo que chega: write(bytes) em ordem, close() -> o que da para fazer com ele, abort().
export async function createSink({ name, size }) {
  const type = typeOf(name)
  if (isApp) {
    const id = app.fileOpen(name, type, size)
    if (!id) throw new Error('Sem espaço ou permissão')
    return {
      write(bytes) { if (!app.fileWrite(id, toBase64(bytes))) throw new Error('Sem espaço no celular') },
      close() {
        const uri = app.fileClose(id)
        if (!uri) throw new Error('Não deu para salvar')
        return { uri, type }
      },
      abort() { app.fileAbort(id) },
    }
  }
  // Navegador: junta em Blobs (o Chromium guarda os grandes em disco) e baixa no fim.
  let small = [], pending = 0, parts = []
  const pack = () => { if (pending) parts.push(new Blob(small)); small = []; pending = 0 }
  return {
    write(bytes) { small.push(bytes.slice()); pending += bytes.byteLength; if (pending > 8e6) pack() },
    close() {
      pack()
      const blob = new Blob(parts, { type })
      parts = []
      saveBlob(blob, name)
      return { blob, type }
    },
    abort() { small = []; parts = [] },
  }
}

export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob)
  Object.assign(document.createElement('a'), { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

// Imagem gerada aqui (tela do PC): no app vai para Downloads/Visor.
export async function saveImage(blob, name) {
  if (!isApp) return saveBlob(blob, name)
  const sink = await createSink({ name, size: blob.size })
  for (let at = 0; at < blob.size; at += 192 * 1024) sink.write(new Uint8Array(await blob.slice(at, at + 192 * 1024).arrayBuffer()))
  return sink.close()
}

export const canShare = (result) => !!result && (isApp ? !!result.uri : !!navigator.canShare && !!result.blob)
export async function shareFile(result, name) {
  if (isApp) return app.fileShare(result.uri, result.type)
  const file = new File([result.blob], name, { type: result.type })
  if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] }).catch(() => {})
}
export function openFile(result, name) {
  if (isApp) return app.fileView(result.uri, result.type)
  saveBlob(result.blob, name)
}

// ---------- enviar ----------
export const fromFile = (file) => ({ name: file.name, size: file.size, read: async (at, length) => new Uint8Array(await file.slice(at, at + length).arrayBuffer()) })

// Escolha de arquivos do sistema (galeria ou gerenciador). Precisa ser chamada dentro de um toque.
export function pickFiles(accept = '') {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, accept })
    input.style.display = 'none'
    const done = (files) => { input.remove(); resolve([...files].map(fromFile)) }
    input.onchange = () => done(input.files)
    input.oncancel = () => done([])
    document.body.append(input) // o WebView do Android ignora o campo fora da pagina
    input.click()
  })
}

// "Compartilhar com o Visor" no Android: o que chegou espera aqui ate escolher o PC.
export function takeShared() {
  if (!app?.sharedList) return null
  let list
  try { list = JSON.parse(app.sharedList() || 'null') } catch { return null }
  if (!list) return null
  const files = (list.files ?? []).map((f, i) => ({ name: f.name, size: f.size, read: async (at, length) => fromBase64(app.sharedRead(i, at, length)) }))
  return files.length || list.text ? { files, text: list.text ?? '' } : null
}

// Aviso do Android que mantem o envio vivo com outro app na frente.
let notified = ''
export function transferNotice(count, percent) {
  if (!app?.transfer) return
  const key = count ? count + ':' + percent : ''
  if (key === notified) return
  notified = key
  app.transfer(count, percent)
}

// ---------- area de transferencia ----------
export async function readClipboard() {
  if (app?.clipboardGet) return app.clipboardGet() || ''
  try { return await navigator.clipboard.readText() } catch { return null }
}
export async function writeClipboard(text) {
  if (app?.clipboardSet) { app.clipboardSet(text); return true }
  try { await navigator.clipboard.writeText(text); return true } catch { return false }
}

// ---------- aparelho ----------
export const buzz = (ms = 8) => navigator.vibrate?.(ms)
// Abrir o teclado fora de um toque (o PC avisou que um campo recebeu o foco): o WebView so mostra pela ponte.
export const showKeyboard = () => app?.keyboard?.()
export const canRotate = !!app?.landscape || !!screen.orientation?.lock
export async function rotate(landscape) {
  if (app?.landscape) return app.landscape(landscape)
  try {
    if (!landscape) return screen.orientation.unlock()
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.()
    await screen.orientation.lock('landscape')
  } catch { /* o navegador nao deixa: gire o aparelho */ }
}
export const canWake = !!app?.wake
export const wakePc = (macs) => app?.wake?.(macs.join(','))
