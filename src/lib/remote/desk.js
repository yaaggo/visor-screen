// Lado do PC do canal 'data': responde aos pedidos de quem controla (janelas, programas, arquivos...) e move arquivos.
//   { t:'rpc', id, m, a } -> { t:'res', id, v } | { t:'res', id, e:'motivo curto' }
// Quem executa e valida e o processo principal do Electron (electron/remote.cjs).
import { ACK_EVERY, Pump, frame, jsonReader, parseFrame, sendJson } from './transfer.js'

const CALLS = new Set([
  'windows', 'shots', 'win', 'apps', 'icons', 'launch', 'open', 'status', 'kill', 'volume', 'media', 'power', 'places', 'list', 'recent',
  'search', 'thumbs', 'stat', 'zip', 'rename', 'mkdir', 'trash', 'openfile', 'reveal', 'clip', 'clipfiles', 'clipimage', 'adminstatus',
])

export class Desk {
  constructor(channel, api, { gentle, alive, onAdmin }) {
    this.onAdmin = onAdmin
    this.channel = channel
    this.api = api
    this.gentle = gentle
    this.alive = alive
    this.pumps = new Map()
    this.puts = new Map() // id -> { acked, size }
    channel.binaryType = 'arraybuffer'
    const read = jsonReader((m) => this.onMessage(m))
    channel.onmessage = (e) => { this.alive(); return typeof e.data === 'string' ? read(e.data) : this.onFrame(e.data) }
  }

  send(m) { return sendJson(this.channel, m) }

  async call(name, args) {
    const r = await this.api.pc(name, args)
    if (r?.error) throw new Error(r.error)
    return r?.value ?? null
  }

  async onMessage(m) {
    if (m?.t === 'ack') return this.pumps.get(m.id)?.ack(m.at)
    if (m?.t !== 'rpc') return
    try { this.send({ t: 'res', id: m.id, v: await this.answer(m.m, m.a ?? {}) }) } catch (error) { this.send({ t: 'res', id: m.id, e: error.message }) }
  }

  answer(name, a) {
    switch (name) {
      case 'put': return this.put(a)
      case 'putdone': this.puts.delete(a.id); return this.call('putdone', { id: String(a.id) })
      case 'putcancel': this.puts.delete(a.id); return this.call('putcancel', { id: String(a.id) })
      case 'get': return this.get(a)
      // Avisos de administrador: o aparelho pede autorizacao ou abre o canal cifrado com o servico.
      case 'adminsetup': return this.onAdmin(a)
      case 'adminopen': return this.call('adminopen', { hello: Uint8Array.from(a.hello) }).then((reply) => [...reply])
      case 'getcancel': this.pumps.get(a.id)?.stop(); return true
      default:
        if (!CALLS.has(name)) throw new Error('Atualize o Visor no PC')
        return this.call(name, a)
    }
  }

  // Celular -> PC. A mesma id de novo continua o arquivo de onde parou.
  async put({ id, name, size, dir }) {
    const { at } = await this.call('put', { id: String(id), name, size, dir })
    this.puts.set(id, { acked: at, size })
    return { at }
  }
  async onFrame(buffer) {
    if (buffer.byteLength < 12) return
    const { id, at, bytes } = parseFrame(buffer)
    const item = this.puts.get(id)
    if (!item) return
    try {
      const written = await this.call('write', { id: String(id), at, data: bytes })
      if (written - item.acked < ACK_EVERY && written < item.size) return
      item.acked = written
      this.send({ t: 'ack', id, at: written })
    } catch (error) {
      if (this.puts.delete(id)) this.send({ t: 'fail', id, e: error.message })
    }
  }

  // PC -> celular.
  async get({ id, path, at = 0, size }) {
    const now = await this.call('stat', { path })
    if (now.size !== size) throw new Error('O arquivo mudou')
    this.pumps.get(id)?.stop()
    const pump = new Pump({
      id, size, at, gentle: this.gentle,
      read: async (from, length) => { const b = await this.call('read', { path, at: from, length }); return b instanceof ArrayBuffer ? new Uint8Array(b) : b },
      send: (data) => this.channel.send(data),
    })
    this.pumps.set(id, pump)
    pump.done.catch((error) => this.send({ t: 'fail', id, e: error.message })).finally(() => { if (this.pumps.get(id) === pump) this.pumps.delete(id) })
    return { at }
  }

  // Quadro de numero 0 = bytes cifrados do visor-service; vazio = o canal com ele fechou.
  admin(data) { if (this.channel.readyState === 'open') this.channel.send(frame(0, 0, data ?? new Uint8Array(0))) }

  close() {
    for (const pump of this.pumps.values()) pump.stop()
    this.pumps.clear()
    this.puts.clear()
    this.channel.onmessage = null
  }
}
