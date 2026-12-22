// Resolucao e fps conforme a banda real, para quem recebe em rede movel (controle remoto e espectador no celular).
// Com 'maintain-resolution' sozinho, 1080p numa banda de 1 Mbps vira uma sequencia de fotos: aqui a imagem desce um
// degrau de cada vez e sobe de volta quando a rede permite. Logica pura (sem WebRTC), testada em tests/adapt.test.js.
//   need: bitrate (bps) a partir do qual o degrau fica bom com conteudo de tela em H264.
const LADDER = [
  { height: 1080, fps: 60, need: 3_000_000 },
  { height: 1080, fps: 30, need: 1_700_000 },
  { height: 720, fps: 30, need: 850_000 },
  { height: 540, fps: 30, need: 480_000 },
  { height: 540, fps: 15, need: 250_000 },
  { height: 360, fps: 15, need: 0 },
]
const DOWN_SAMPLES = 2    // amostras seguidas (1/s) sem banda para o degrau atual
const UP_SAMPLES = 4      // com folga medida para o degrau de cima
const QUIET_SAMPLES = 8   // tela quase parada: a estimativa de banda nao cresce sem trafego, entao tenta subir
const CPU_SAMPLES = 4
const STARVED = 3         // a tela muda, mas menos da metade dos quadros sai (quase nenhum pesa 1,5)
const HEADROOM = 1.2
const REGRET_MS = 15000   // caiu logo depois de subir: espera o dobro antes da proxima tentativa
const MAX_WAIT_MS = 60000

export class Adapter {
  constructor(limits) { this.configure(limits) }

  // limits: { height, fps, bitrate } da qualidade escolhida (o primeiro degrau).
  configure({ height, fps, bitrate }) {
    const top = { height, fps, need: LADDER.find((t) => t.height === height && t.fps === fps)?.need ?? bitrate * 0.4 }
    top.need = Math.min(top.need, bitrate * 0.75)
    this.bitrate = bitrate
    this.tiers = [top, ...LADDER.filter((t) => t.height <= height && t.fps <= fps && t.need < top.need)]
    this.index = 0
    this.low = this.high = this.quiet = this.cpu = this.starved = 0
    this.upAt = -Infinity
    this.waitUntil = -Infinity
    this.wait = 0
    return this.tier
  }

  get tier() { return this.tiers[this.index] }

  // Amostra de 1 s: available = estimativa de banda, sent = bitrate enviado (bps), limit = qualityLimitationReason,
  // capture e fps = quadros por segundo na origem e enviados.
  // Devolve o degrau novo quando muda, senao null.
  update({ available, sent = 0, limit = 'none', capture = null, fps = null }, now = Date.now()) {
    // Depois de uma queda brusca o encoder segura quadros e envia bem menos que a estimativa: so os fps denunciam.
    const target = this.tier.fps
    const starved = capture != null && fps != null && capture >= target * 0.8 && fps < target * 0.5
    this.starved = starved ? this.starved + (fps < target * 0.2 ? 1.5 : 1) : 0
    const known = available > 0
    if (!known && this.starved < STARVED) return null
    const usable = known ? Math.min(available, this.bitrate) : this.tier.need
    const filling = sent > available * 0.55
    this.low = filling && usable < this.tier.need ? this.low + 1 : 0
    this.cpu = limit === 'cpu' ? this.cpu + 1 : 0
    if ((this.low >= DOWN_SAMPLES || this.cpu >= CPU_SAMPLES || this.starved >= STARVED) && this.index < this.tiers.length - 1) {
      if (now - this.upAt < REGRET_MS) {
        this.wait = Math.min(MAX_WAIT_MS, Math.max(REGRET_MS, this.wait * 2))
        this.waitUntil = now + this.wait
      }
      // Banda muito abaixo: vai direto ao degrau que cabe.
      do this.index++
      while (this.low >= DOWN_SAMPLES && usable < this.tier.need && this.index < this.tiers.length - 1)
      return this.changed()
    }
    if (!this.index || now < this.waitUntil || limit === 'cpu' || starved) { this.high = this.quiet = 0; return null }
    const next = this.tiers[this.index - 1]
    this.high = usable >= Math.min(next.need * HEADROOM, this.bitrate) ? this.high + 1 : 0
    this.quiet = filling ? 0 : this.quiet + 1
    if (this.high < UP_SAMPLES && this.quiet < QUIET_SAMPLES) return null
    this.index--
    this.upAt = now
    return this.changed()
  }

  changed() {
    this.low = this.high = this.quiet = this.cpu = this.starved = 0
    return this.tier
  }
}
