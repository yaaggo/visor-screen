// Fila entre o som capturado (pacotes de 10 ms em tempo real) e a placa de som. Roda dentro do AudioWorklet: o codigo
// da classe vai como texto (appAudio.js), entao ela nao pode usar nada de fora.
// Quando o app engasga, os pacotes chegam juntos e a fila cresce. Como entra e sai na mesma velocidade, ela nunca
// voltaria sozinha: o som ficaria atrasado ate o fim da transmissao, e o WebRTC nao enxerga esse atraso.
// Aqui, o que sobrou na fila durante um segundo inteiro e atraso puro e sai com uma emenda suave.
export class PcmQueue {
  constructor(rate) {
    this.rate = rate
    this.max = rate * 0.12
    this.base = rate * 0.02    // folga minima para o pacote atrasado
    this.top = rate * 0.06
    this.step = rate * 0.01
    this.fade = rate * 0.005
    this.slack = this.base
    this.q = []
    this.head = 0              // amostras ja lidas de q[0]
    this.pending = 0           // quadros (L+R) na fila
    this.low = Infinity        // menor fila da janela
    this.seen = 0
    this.calm = 0
    this.empty = Infinity      // quadros de silencio desde que a fila secou (nada tocou ainda)
    this.tail = null           // trecho antigo que some durante a emenda
    this.tailAt = 0
  }

  push(chunk) {
    // Secou por pouco tempo no meio do som: foi engasgada, entao vale guardar mais folga.
    if (this.empty && this.empty < this.rate * 0.2) {
      this.slack = Math.min(this.top, this.slack + this.step)
      this.calm = 0
    }
    this.empty = 0
    this.q.push(chunk)
    this.pending += chunk.length / 2
    if (this.pending > this.max) this.skip(this.pending - this.max)
  }

  skip(frames) {
    this.pending -= frames
    let samples = frames * 2
    while (samples > 0 && this.q.length) {
      const left = this.q[0].length - this.head
      if (samples < left) { this.head += samples; return }
      samples -= left
      this.q.shift()
      this.head = 0
    }
  }

  // Corta `frames` quadros cruzando o trecho antigo com o novo.
  trim(frames) {
    const tail = new Float32Array(this.fade * 2)
    let buf = 0, at = this.head
    for (let i = 0; i < tail.length; i++) {
      while (this.q[buf] && at >= this.q[buf].length) { buf++; at = 0 }
      tail[i] = this.q[buf] ? this.q[buf][at++] : 0
    }
    this.skip(frames)
    this.tail = tail
    this.tailAt = 0
  }

  review() {
    const extra = Math.floor(this.low - this.slack)
    if (extra > this.fade) this.trim(extra)
    if (++this.calm >= 30) {
      this.calm = 0
      this.slack = Math.max(this.base, this.slack - this.step)
    }
    this.low = Infinity
    this.seen = 0
  }

  read(L, R) {
    this.low = Math.min(this.low, this.pending)
    this.seen += L.length
    if (this.seen >= this.rate) this.review()
    for (let i = 0; i < L.length; i++) {
      let l = 0, r = 0
      if (this.pending > 0) {
        const buf = this.q[0]
        l = buf[this.head]
        r = buf[this.head + 1]
        this.skip(1)
      } else this.empty++
      if (this.tail) {
        const k = (this.tailAt + 1) / (this.fade + 1)
        l = l * k + this.tail[this.tailAt * 2] * (1 - k)
        r = r * k + this.tail[this.tailAt * 2 + 1] * (1 - k)
        if (++this.tailAt >= this.fade) this.tail = null
      }
      L[i] = l
      R[i] = r
    }
  }
}
