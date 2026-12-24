// Arquivos pelo canal 'data' (confiavel, em ordem), nos dois sentidos. Logica sem interface nem Electron:
//   quadro = [id u32][posicao f64][bytes]; quem recebe grava e responde { t:'ack', id, at } com o total gravado.
// Quem envia mantem no ar so o que cabe na janela (Flow): numa rede movel, mandar sem limite enche as filas do caminho e
// atrasa a imagem e os cliques em segundos.
export const HEAD = 12
const BLOCK = 256 * 1024      // leitura do disco
const FRAME = 16 * 1024       // com imagem na tela: um quadro grande seguraria os cliques no mesmo caminho
const FRAME_FAST = 60 * 1024

// Quem recebe confirma a cada ACK_EVERY. Tem de ser bem menor que a menor janela: com a janela cheia e nada a
// confirmar, os dois lados esperariam um pelo outro para sempre.
export const ACK_EVERY = 32 * 1024
const MIN = 128 * 1024, MAX = 4 * 1024 * 1024

// Janela que segue o atraso: cresce enquanto a resposta chega no tempo normal e encolhe quando as filas enchem.
export class Flow {
  constructor() { this.window = 256 * 1024; this.inflight = 0; this.marks = []; this.base = Infinity; this.cutAt = -Infinity; this.end = 0 }
  start(at) { this.end = this.acked = at; this.inflight = 0; this.marks = [] }
  room() { return this.inflight < this.window }
  sent(end, now) { this.end = end; this.inflight = end - this.acked; this.marks.push([end, now]) }
  // gentle = ha imagem na tela: tolera pouco atraso extra. Sem imagem, a velocidade vale mais.
  ack(at, now, gentle) {
    if (at <= this.acked) return
    let sentAt = null
    while (this.marks.length && this.marks[0][0] <= at) sentAt = this.marks.shift()[1]
    const gained = at - this.acked
    this.acked = at
    this.inflight = this.end - at
    if (sentAt === null) return
    const rtt = now - sentAt
    this.base = Math.min(this.base, rtt)
    if (rtt > this.base + (gentle ? 90 : 700)) {
      if (now - this.cutAt >= rtt) { this.window = Math.max(MIN, this.window * 0.7); this.cutAt = now }
    } else this.window = Math.min(MAX, this.window + gained)
  }
}

export function frame(id, at, bytes) {
  const out = new Uint8Array(HEAD + bytes.byteLength), view = new DataView(out.buffer)
  view.setUint32(0, id)
  view.setFloat64(4, at)
  out.set(bytes, HEAD)
  return out
}
export function parseFrame(buffer) {
  const view = new DataView(buffer)
  return { id: view.getUint32(0), at: view.getFloat64(4), bytes: new Uint8Array(buffer, HEAD) }
}

// Envia de `at` ate o fim. read(posicao, tamanho) -> Uint8Array; send(quadro) pode lancar (canal fechado).
export class Pump {
  constructor({ id, size, at = 0, read, send, gentle = () => false, now = () => performance.now() }) {
    Object.assign(this, { id, size, at, read, send, gentle, now })
    this.flow = new Flow()
    this.flow.start(at)
    this.stopped = null
    this.done = this.run()
    this.done.catch(() => {})
  }

  async run() {
    while (this.at < this.size) {
      const block = await this.read(this.at, Math.min(BLOCK, this.size - this.at))
      if (!block?.byteLength) throw new Error('O arquivo mudou')
      for (let from = 0; from < block.byteLength;) {
        await this.until(() => this.flow.room())
        const bytes = block.subarray(from, from + (this.gentle() ? FRAME : FRAME_FAST))
        this.send(frame(this.id, this.at, bytes))
        from += bytes.byteLength
        this.at += bytes.byteLength
        this.flow.sent(this.at, this.now())
      }
    }
    await this.until(() => this.flow.acked >= this.size)
  }

  async until(ready) {
    while (!ready()) {
      if (this.stopped) throw this.stopped
      await new Promise((resolve) => { this.wake = resolve })
    }
    if (this.stopped) throw this.stopped
  }
  ack(at) { this.flow.ack(at, this.now(), this.gentle()); this.wake?.() }
  stop(reason = 'Cancelado') { this.stopped ??= new Error(reason); this.wake?.() }
}

// Mensagens maiores que o limite do DataChannel (listas com miniaturas) vao em pedacos.
const PIECE = 60_000
export function sendJson(channel, message) {
  if (channel?.readyState !== 'open') return false
  const text = JSON.stringify(message)
  if (text.length <= PIECE) channel.send(text)
  else for (let i = 0; i < text.length; i += PIECE) channel.send(JSON.stringify({ t: 'part', s: text.slice(i, i + PIECE), end: i + PIECE >= text.length }))
  return true
}
export function jsonReader(onMessage) {
  let parts = ''
  return (text) => {
    let m
    try { m = JSON.parse(text) } catch { return }
    if (m?.t !== 'part') return onMessage(m)
    parts += m.s
    if (parts.length > 64e6) parts = ''
    if (!m.end) return
    const whole = parts
    parts = ''
    try { m = JSON.parse(whole) } catch { return }
    onMessage(m)
  }
}
// 0 e reservado aos bytes do visor-service.
export const transferId = () => crypto.getRandomValues(new Uint32Array(1))[0] || 1
