// Fila de arquivos de quem controla. Um de cada vez por sentido; a queda da conexao so pausa: ao reconectar, cada
// arquivo continua de onde parou.
//   item: { id, kind: 'up'|'down', name, size, at, state: 'wait'|'run'|'done'|'error', error, speed, result }
import { ACK_EVERY, Pump, parseFrame, transferId } from './transfer.js'
import { createSink, transferNotice } from './device.js'

const KEEP = 40 // concluidos na lista

export class Transfers {
  constructor(client) {
    this.client = client
    this.items = []
    this.fns = new Set()
    this.view = []
    this.lanes = { up: null, down: null }
  }

  subscribe = (fn) => { this.fns.add(fn); return () => this.fns.delete(fn) }
  snapshot = () => this.view
  emit(now = false) {
    if (now) { clearTimeout(this.timer); this.timer = null } else if (this.timer) return
    const flush = () => {
      this.timer = null
      this.view = this.items.map((i) => ({ id: i.id, kind: i.kind, name: i.name, size: i.size, at: i.at, state: i.state, error: i.error, speed: i.speed, result: i.result, remote: i.remote }))
      const live = this.items.filter((i) => i.state === 'run' || i.state === 'wait')
      const total = live.reduce((n, i) => n + i.size, 0), at = live.reduce((n, i) => n + i.at, 0)
      transferNotice(live.length, total ? Math.round(at / total * 100) : 0)
      for (const fn of this.fns) fn()
    }
    if (now) flush()
    else this.timer = setTimeout(flush, 200)
  }

  get active() { return this.items.some((i) => i.state === 'run' || i.state === 'wait') }

  // files: [{ name, size, read(at, length) -> Promise<Uint8Array> }]; dir null = Downloads\Visor no PC.
  // Devolve uma promessa com os itens concluidos (para colar no PC em seguida).
  upload(files, dir = null) { return this.add(files.map((f) => ({ kind: 'up', name: f.name, size: f.size, source: f, dir }))) }
  // files: [{ path, name, size }] do PC.
  download(files) { return this.add(files.map((f) => ({ kind: 'down', name: f.name, size: f.size, path: f.path }))) }

  add(list) {
    const items = list.map((x) => {
      const item = { id: transferId(), at: 0, state: 'wait', error: null, speed: 0, result: null, ...x }
      item.finished = new Promise((resolve) => { item.settle = resolve })
      return item
    })
    this.items.push(...items)
    this.emit(true)
    this.next('up')
    this.next('down')
    return Promise.all(items.map((i) => i.finished)).then(() => items.filter((i) => i.state === 'done'))
  }

  cancel(id) {
    const item = this.items.find((i) => i.id === id)
    if (!item) return
    const running = item.state === 'run' || item.state === 'wait'
    this.items = this.items.filter((i) => i !== item)
    if (running) this.end(item, 'error', 'Cancelado')
    this.emit(true)
  }
  clear() { this.items = this.items.filter((i) => i.state === 'run' || i.state === 'wait'); this.emit(true) }
  retry(id) {
    const item = this.items.find((i) => i.id === id && i.state === 'error')
    if (!item) return
    Object.assign(item, { id: transferId(), state: 'wait', error: null, at: 0, sink: null })
    this.emit(true)
    this.next(item.kind)
  }
  cancelAll() { for (const i of [...this.items]) if (i.state === 'run' || i.state === 'wait') this.cancel(i.id) }

  next(kind) {
    if (this.lanes[kind] || !this.client.canCall) return
    const item = this.items.find((i) => i.kind === kind && (i.state === 'wait' || i.state === 'run'))
    if (!item) return
    this.lanes[kind] = item
    item.state = 'run'
    item.mark = { at: item.at, t: performance.now() }
    this.emit(true)
    const work = kind === 'up' ? this.send(item) : this.receive(item)
    work.catch((error) => {
      // Sem conexao: o item continua na frente da fila e volta em resume().
      if (error?.lost || !this.client.canCall) { if (this.lanes[kind] === item) this.lanes[kind] = null; item.pump?.stop(); return }
      this.end(item, 'error', error.message)
    })
  }

  progress(item, at) {
    item.at = at
    const now = performance.now(), dt = now - item.mark.t
    if (dt > 800) { item.speed = Math.max(0, (at - item.mark.at) / dt * 1000); item.mark = { at, t: now } }
    this.emit()
  }

  end(item, state, error = null) {
    if (item.state === 'done' || item.state === 'error') return
    item.state = state
    item.error = error
    item.speed = 0
    item.pump?.stop()
    if (state === 'error') {
      item.sink?.abort()
      if (this.client.canCall) this.client.rpc(item.kind === 'up' ? 'putcancel' : 'getcancel', { id: item.id }).catch(() => {})
    }
    item.settle?.()
    const ended = this.items.filter((i) => i.state === 'done' || i.state === 'error')
    if (ended.length > KEEP) this.items = this.items.filter((i) => !ended.slice(0, ended.length - KEEP).includes(i))
    if (this.lanes[item.kind] === item) this.lanes[item.kind] = null
    this.emit(true)
    this.next(item.kind)
  }

  // ---------- celular -> PC ----------
  async send(item) {
    const { client } = this
    const { at } = await client.rpc('put', { id: item.id, name: item.name, size: item.size, dir: item.dir })
    if (item.state !== 'run') return
    this.progress(item, at)
    item.pump = new Pump({
      id: item.id, size: item.size, at, gentle: () => client.videoOn, read: (from, length) => item.source.read(from, length),
      send: (data) => client.data.send(data),
    })
    await item.pump.done
    if (item.state !== 'run') return
    item.remote = await client.rpc('putdone', { id: item.id })
    this.end(item, 'done')
  }

  // ---------- PC -> celular ----------
  async receive(item) {
    const { client } = this
    item.sink ??= await createSink(item)
    if (item.state !== 'run') return item.sink.abort()
    await item.chain // gravacoes da conexao anterior que ainda estavam na fila
    item.written = item.acked = item.at
    item.chain = Promise.resolve()
    await client.rpc('get', { id: item.id, path: item.path, at: item.at, size: item.size })
    if (!item.size) await this.received(item)
  }
  async received(item) {
    try { item.result = await item.sink.close(); this.end(item, 'done') } catch (error) { this.end(item, 'error', error.message) }
  }

  // ---------- canal ----------
  onFrame(buffer) {
    const { id, at, bytes } = parseFrame(buffer)
    if (id === 0) return this.client.onAdminData(bytes)
    const item = this.lanes.down
    if (item?.id !== id || item.state !== 'run') return
    item.chain = item.chain.then(async () => {
      if (at !== item.written || item.state !== 'run') return
      await item.sink.write(bytes)
      item.written += bytes.byteLength
      this.progress(item, item.written)
      const last = item.written === item.size
      if (last || item.written - item.acked >= ACK_EVERY) { item.acked = item.written; this.client.sendData({ t: 'ack', id, at: item.written }) }
      if (last) await this.received(item)
    }).catch((error) => this.end(item, 'error', error.message))
  }
  onAck(id, at) {
    const item = this.lanes.up
    if (item?.id !== id) return
    item.pump?.ack(at)
    this.progress(item, at)
  }
  onFail(id, error) {
    const item = this.items.find((i) => i.id === id)
    if (item) this.end(item, 'error', error)
  }

  // Conexao caiu ou voltou (client.js).
  pause() {
    for (const kind of ['up', 'down']) { this.lanes[kind]?.pump?.stop('Sem conexão'); this.lanes[kind] = null }
  }
  resume() { this.next('up'); this.next('down') }
}
