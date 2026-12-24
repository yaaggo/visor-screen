// Avisos de administrador e tela de bloqueio: canal cifrado direto entre este aparelho e o visor-service do PC.
// O Visor do PC so carrega os bytes, entao nenhum programa de la consegue clicar em "Sim" nem ler a senha.
// O protocolo esta descrito em electron/capture-rs/src/secure.rs.
const PUBLIC = 65
const CURVE = { name: 'ECDH', namedCurve: 'P-256' }
const text = new TextEncoder()
export const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length } return out }

export const newIdentity = () => crypto.subtle.generateKey(CURVE, false, ['deriveBits']) // a chave privada nao sai do aparelho
export const publicOf = async (identity) => new Uint8Array(await crypto.subtle.exportKey('raw', identity.publicKey))

// Mesmos 8 digitos do aviso no PC.
export async function codeOf(publicKey) {
  const d = new DataView(await crypto.subtle.digest('SHA-256', publicKey))
  const n = String(d.getBigUint64(0) % 100_000_000n).padStart(8, '0')
  return n.slice(0, 4) + ' ' + n.slice(4)
}

// Guardada no IndexedDB como objeto nao exportavel.
let saved = null
export function deviceIdentity() {
  saved ??= new Promise((resolve, reject) => {
    const open = indexedDB.open('visor-remote', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('keys')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const read = open.result.transaction('keys').objectStore('keys').get('admin')
      read.onerror = () => reject(read.error)
      read.onsuccess = async () => {
        if (read.result) return resolve(read.result)
        const fresh = await newIdentity()
        const write = open.result.transaction('keys', 'readwrite')
        write.objectStore('keys').put(fresh, 'admin')
        write.oncomplete = () => resolve(fresh)
        write.onerror = () => reject(write.error)
      }
    }
  })
  saved.catch(() => { saved = null })
  return saved
}

// PCs onde este aparelho foi autorizado e a chave do servico de cada um: outra chave = outro servico no lugar dele.
const PINS = 'visor.remoteAdmin'
const pins = () => { try { return JSON.parse(localStorage.getItem(PINS)) || {} } catch { return {} } }
export const pinOf = (hostId) => pins()[hostId] ?? null
export function setPin(hostId, key) {
  const all = pins()
  if (key) all[hostId] = key; else delete all[hostId]
  localStorage.setItem(PINS, JSON.stringify(all))
}

export class AdminLink {
  // exchange(hello) -> resposta do servico; send(bytes cifrados); onMessage(tipo, bytes); onEnd()
  constructor({ identity, pin, exchange, send, onMessage, onEnd }) {
    Object.assign(this, { identity, pin, exchange, sendRaw: send, onMessage, onEnd })
    this.out = this.in = 0
    this.sending = this.reading = Promise.resolve()
    this.live = false
  }

  async open() {
    const hello = join(await publicOf(this.identity), crypto.getRandomValues(new Uint8Array(16)))
    const reply = new Uint8Array(await this.exchange(hello))
    if (reply.length !== PUBLIC * 2) throw new Error('Não deu certo')
    this.service = toHex(reply.subarray(0, PUBLIC))
    if (this.pin && this.pin !== this.service) throw new Error('O PC mudou. Ative de novo')
    const shared = []
    for (const at of [0, PUBLIC]) {
      const other = await crypto.subtle.importKey('raw', reply.slice(at, at + PUBLIC), CURVE, false, [])
      shared.push(new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: other }, this.identity.privateKey, 256)))
    }
    const salt = await crypto.subtle.digest('SHA-256', join(hello, reply))
    const base = await crypto.subtle.importKey('raw', join(...shared), 'HKDF', false, ['deriveKey'])
    const key = (info, use) => crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: text.encode(info) }, base, { name: 'AES-GCM', length: 256 }, false, [use])
    this.seal = await key('visor-admin phone', 'encrypt')
    this.unseal = await key('visor-admin service', 'decrypt')
    this.live = true
    return this
  }

  // O numero da mensagem e o nonce: fora de ordem ou repetida, ela nao abre do outro lado.
  nonce(count) { const iv = new Uint8Array(12); new DataView(iv.buffer).setBigUint64(4, BigInt(count)); return iv }

  command(line) {
    if (!this.live) return
    const iv = this.nonce(this.out++)
    this.sending = this.sending.then(async () => {
      const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.seal, text.encode(line))
      if (this.live) this.sendRaw(new Uint8Array(sealed))
    }).catch(() => this.end())
  }

  receive(bytes) {
    if (!bytes) return this.end()
    if (!this.live) return
    const iv = this.nonce(this.in++)
    this.reading = this.reading.then(async () => {
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, this.unseal, bytes))
      if (this.live) this.onMessage(plain[0], plain.subarray(1))
    }).catch(() => this.end())
  }

  end() { if (!this.live) return; this.live = false; this.onEnd?.() }
}

// Comando da sessao -> linhas do agente (electron/capture-rs/src/agent.rs).
export function linesFor(m) {
  const key = (vk, d) => `key ${vk} ${d ? 1 : 0}`
  switch (m.t) {
    case 'pos': return [`pos ${m.x} ${m.y}`]
    case 'btn': return [`btn ${m.b} ${m.d ? 1 : 0}`]
    case 'click': return [...(typeof m.x === 'number' ? [`pos ${m.x} ${m.y}`] : []), `btn ${m.b} 1`, `btn ${m.b} 0`]
    case 'wheel': return [`wheel ${m.dy} ${m.dx}`]
    case 'key': return [key(m.vk, m.d)]
    case 'combo': return [...m.vks.map((v) => key(v, 1)), ...[...m.vks].reverse().map((v) => key(v, 0))]
    case 'text': return [`text ${m.s.replace(/[\r\n]/g, '')}`]
    case 'release': return ['release']
    default: return null // o resto (qualidade, area de transferencia...) segue pelo caminho normal
  }
}
