// Quem controla (celular, navegador, outro PC). Ver docs/controle-remoto.md.
//
// Estados: idle | asking | pending | connecting | live | reconnecting | denied | busy | lost | failed
// Depois de 'live', uma queda (troca Wi-Fi/4G, tela bloqueada, PC sem resposta) vira 'reconnecting': a ultima imagem
// fica na tela e um novo pedido com outro sid e feito ate voltar; o PC reaproveita a captura aberta.
import { createIceLoader } from '../ice.js'
import { API_BASE } from '../env.js'
import { hostsIn, remoteBus } from './bus.js'
import { defaultQuality, deviceIdentity, quality, rid } from './shared.js'

const loadIce = createIceLoader(`${API_BASE}/api/turn`)
const HELLO_EVERY_MS = 2500
const HELLO_TRIES = 4
const CONNECT_MS = 20000
const DROP_MS = 3000            // 'disconnected' pode se recuperar sozinho; depois disso reconecta
const RETRY_MS = [0, 800, 1500, 3000, 5000]
const GIVE_UP_MS = 90000        // com a pagina visivel
const TEXT_CHUNK = 400          // o PC aceita ate 500 caracteres por mensagem de texto
const MAX_CLIP = 60_000        // uma mensagem do DataChannel leva ate 256 KB
const EMPTY_STATS = { bytes: 0, mbps: 0, rtt: null, fps: null, width: null, height: null }
const RESUMABLE = new Set(['timeout', 'error'])

export class RemoteClient {
  constructor({ uid, onChange, bus = null }) {
    this.uid = uid
    this.givenBus = bus
    this.onChange = onChange
    this.me = deviceIdentity()
    this.hosts = []
    this.state = 'idle'
    this.cursorFns = new Set()
    this.pos = 0
    this.closed = false
    this.reset()
  }

  reset() {
    this.target = null
    this.code = null
    this.stream = null
    this.info = null
    this.clip = null
    this.resuming = false
    this.tries = 0
    this.audioOn = false
    this.pastBytes = 0
    this.stats = { ...EMPTY_STATS }
  }

  emit() {
    if (this.closed) return
    this.onChange?.({
      status: this.bus?.status ?? null, hosts: this.hosts, state: this.state, code: this.code, target: this.target,
      stream: this.stream, info: this.info, stats: { ...this.stats }, clip: this.clip,
    })
  }

  set(state) { this.state = state; this.emit() }

  start() {
    void loadIce()
    this.bus = this.givenBus ?? remoteBus(this.uid)
    const ownHost = window.visor?.desktop && !this.givenBus ? localStorage.getItem('visor.remoteHostId') : null
    this.onSync = (state) => { this.hosts = hostsIn(state).filter((h) => h.hostId !== ownHost); this.emit() }
    this.onMsg = (p) => this.onSignal(p)
    this.onStatus = () => this.emit()
    this.bus.syncs.add(this.onSync)
    this.bus.handlers.add(this.onMsg)
    this.bus.statuses.add(this.onStatus)
    this.onVisible = () => (document.visibilityState === 'visible' ? this.resume() : this.suspend())
    this.onNetwork = () => {
      this.bus?.wake()
      if (this.pc && this.state === 'live' && this.pc.connectionState !== 'connected') this.drop()
      else if (this.state === 'reconnecting') this.retry(0)
    }
    document.addEventListener('visibilitychange', this.onVisible)
    addEventListener('online', this.onNetwork)
    navigator.connection?.addEventListener?.('change', this.onNetwork)
    this.onSync(this.bus.state())
  }

  stop() {
    this.disconnect()
    this.closed = true
    if (!this.bus) return
    document.removeEventListener('visibilitychange', this.onVisible)
    removeEventListener('online', this.onNetwork)
    navigator.connection?.removeEventListener?.('change', this.onNetwork)
    this.bus.syncs.delete(this.onSync)
    this.bus.handlers.delete(this.onMsg)
    this.bus.statuses.delete(this.onStatus)
    this.bus.release()
    this.bus = null
  }

  // ---------- segundo plano ----------

  // Tela bloqueada ou outro app na frente: solta o que estiver apertado e o PC para de mandar video (dados moveis).
  suspend() {
    this.sendCtl({ t: 'release' })
    this.sendCtl({ t: 'pause', on: true })
  }

  resume() {
    this.bus?.wake()
    if (this.state === 'live') {
      if (this.pc?.connectionState === 'connected') this.sendCtl({ t: 'pause', on: false })
      else this.drop()
    } else if (this.state === 'reconnecting') { this.lostAt = Date.now(); this.retry(0) }
  }

  // ---------- pedido ----------

  connect(host, opts = {}) {
    this.disconnect()
    this.target = { hostId: host.hostId, name: host.name, screens: host.screens ?? [] }
    this.quality = opts.quality ?? defaultQuality()
    this.screen = opts.screen ?? null
    this.ask()
  }

  // Pede acesso e repete ate o PC responder: a primeira mensagem pode sair por um socket ainda reconectando.
  // Vai para '*' (o hostId filtra): a instancia do PC muda quando o Visor reinicia.
  ask() {
    this.closePc()
    this.sid = rid()
    const { sid } = this
    this.set(this.resuming ? 'reconnecting' : 'asking')
    let tries = 0
    const hello = () => {
      if (this.sid !== sid) return
      if (tries === HELLO_TRIES) return this.fail()
      if (tries === 1) this.bus?.wake()
      tries++
      this.bus?.send('*', 'hello', { hostId: this.target.hostId, sid, device: this.me.id, token: this.me.token, name: this.me.name })
      this.timer = setTimeout(hello, HELLO_EVERY_MS)
    }
    hello()
  }

  // Tentativa sem sucesso: reconectando, tenta de novo ate GIVE_UP_MS; no primeiro pedido, avisa.
  fail() {
    if (this.resuming) return this.retry()
    this.finish('failed')
  }

  // Fim definitivo com motivo (denied | busy | lost | failed): o aviso fica ate o usuario fechar.
  finish(state) {
    this.closePc()
    const { target } = this
    this.reset()
    this.target = target
    this.set(state)
  }

  // Conexao que estava no ar caiu.
  drop() {
    if (this.state !== 'live') return this.fail()
    this.resuming = true
    this.tries = 0
    this.lostAt = Date.now()
    this.retry()
  }

  retry(delay = RETRY_MS[Math.min(this.tries, RETRY_MS.length - 1)]) {
    this.closePc()
    this.tries++
    this.set('reconnecting')
    // Pagina escondida: espera voltar (resume), sem gastar bateria nem o prazo.
    if (document.visibilityState === 'hidden') return
    if (Date.now() - this.lostAt > GIVE_UP_MS) return this.finish('failed')
    this.timer = setTimeout(() => this.ask(), delay)
  }

  async onSignal(p) {
    if (!this.target || p.hostId !== this.target.hostId) return
    if (p.sid && p.sid !== this.sid && !(p.type === 'bye' && p.sid === this.liveSid)) return
    const waiting = !this.pc && ['asking', 'pending', 'reconnecting'].includes(this.state)
    switch (p.type) {
      case 'pending':
        if (!waiting) return
        clearTimeout(this.timer)
        this.code = p.code
        this.resuming = false
        return this.set('pending')
      case 'denied': case 'busy': return waiting ? this.finish(p.type) : undefined
      case 'ok':
        if (!waiting) return
        this.peer = p.from
        if (p.screens?.length) this.target.screens = p.screens
        return this.offer().catch((error) => { console.warn('[remote] offer:', error); this.fail() })
      case 'answer':
        if (!this.pc || this.pc.signalingState !== 'have-local-offer') return
        try {
          await this.pc.setRemoteDescription({ type: 'answer', sdp: p.sdp })
          for (const c of this.earlyIce.splice(0)) this.pc?.addIceCandidate(c).catch(() => {})
        } catch (error) { console.warn('[remote] answer:', error); this.fail() }
        return
      case 'ice':
        if (!p.candidate) return
        if (this.pc?.remoteDescription) this.pc.addIceCandidate(p.candidate).catch(() => {})
        else this.earlyIce?.push(p.candidate)
        return
      case 'bye':
        if (this.state === 'idle') return
        if (!RESUMABLE.has(p.reason)) return this.finish('lost')
        // O PC desistiu da conexao antiga enquanto uma nova ja esta sendo pedida: nada a fazer.
        return p.sid === this.sid ? this.drop() : undefined
    }
  }

  // ---------- conexao ----------

  async offer() {
    clearTimeout(this.timer)
    const { sid } = this
    this.code = null
    const pc = this.pc = new RTCPeerConnection()
    this.earlyIce = []
    const alive = () => this.pc === pc
    this.timer = setTimeout(() => { if (alive()) this.fail() }, CONNECT_MS)
    this.set(this.resuming ? 'reconnecting' : 'connecting')

    const vt = pc.addTransceiver('video', { direction: 'recvonly' })
    pc.addTransceiver('audio', { direction: 'recvonly' })
    this.ctl = pc.createDataChannel('ctl', { ordered: true })
    this.move = pc.createDataChannel('move', { ordered: false, maxRetransmits: 0 })
    this.ctl.onmessage = this.move.onmessage = (e) => this.onData(e.data)
    this.ctl.onopen = () => { this.beat = setInterval(() => this.sendCtl({ t: 'hb' }), 2000) }
    // O PC fechou a conexao (app encerrado): o 'bye' com o motivo costuma chegar antes; sem ele, reconecta.
    this.ctl.onclose = () => { if (alive()) this.dropTimer ??= setTimeout(() => { if (alive()) this.drop() }, 1200) }
    const stream = new MediaStream()
    pc.ontrack = (e) => {
      stream.addTrack(e.track)
      if ('playoutDelayHint' in e.receiver) e.receiver.playoutDelayHint = 0
      if ('jitterBufferTarget' in e.receiver) e.receiver.jitterBufferTarget = 0
    }
    pc.onicecandidate = (e) => e.candidate && this.send('ice', { sid, candidate: e.candidate.toJSON() })
    pc.onconnectionstatechange = () => {
      if (!alive()) return
      const state = pc.connectionState
      if (state !== 'disconnected') { clearTimeout(this.dropTimer); this.dropTimer = null }
      if (state === 'connected') {
        clearTimeout(this.timer)
        this.liveSid = sid
        this.stream = stream
        this.resuming = false
        this.tries = 0
        this.set('live')
      } else if (state === 'failed') this.drop()
      else if (state === 'disconnected') this.dropTimer ??= setTimeout(() => { if (alive()) this.drop() }, DROP_MS)
    }
    const [iceServers] = await Promise.all([loadIce(), preferHardware(vt)])
    if (!alive()) return
    pc.setConfiguration({ iceServers })
    await pc.setLocalDescription(await pc.createOffer())
    if (!alive()) return
    this.send('offer', { sid, sdp: pc.localDescription.sdp, quality: this.quality, screen: this.screen })
    this.lastBytes = null
    this.statsTimer = setInterval(() => this.poll(), 1000)
  }

  send(type, data) { this.bus?.send(this.peer ?? '*', type, { hostId: this.target?.hostId, ...data }) }

  onData(raw) {
    let m
    try { m = JSON.parse(raw) } catch { return }
    if (m.t === 'cur') {
      this.cursor = { x: m.x, y: m.y, k: m.k ?? this.cursor?.k ?? 'arrow' }
      for (const fn of this.cursorFns) fn(this.cursor)
    } else if (m.t === 'info') {
      this.info = m
      this.screen = m.screen
      // O PC reiniciou no meio da sessao: o som volta como estava.
      if (this.audioOn && !m.audio && !this.audioAsked) { this.audioAsked = true; this.sendCtl({ t: 'audio', on: true }) }
      this.emit()
    } else if (m.t === 'clip') { this.clip = { text: String(m.s ?? ''), at: Date.now() }; this.emit() }
  }

  onCursor(fn) { this.cursorFns.add(fn); return () => this.cursorFns.delete(fn) }

  async poll() {
    const { pc } = this
    const report = await pc?.getStats().catch(() => null)
    if (!report || this.pc !== pc) return
    let selected = null, pair = null, video = null
    report.forEach((r) => {
      if (r.type === 'transport' && r.selectedCandidatePairId) selected = r.selectedCandidatePairId
      if (r.type === 'candidate-pair' && (r.nominated || r.selected) && r.state === 'succeeded') pair = r
      if (r.type === 'inbound-rtp' && r.kind === 'video') video = r
    })
    pair = report.get(selected) ?? pair
    if (pair) {
      // Bytes da conexao inteira (video, audio, controle, cabecalhos), nos dois sentidos; soma as conexoes anteriores.
      const bytes = (pair.bytesReceived ?? 0) + (pair.bytesSent ?? 0), now = performance.now()
      if (this.lastBytes && bytes >= this.lastBytes.bytes) this.stats.mbps = (bytes - this.lastBytes.bytes) * 8 / ((now - this.lastBytes.at) / 1000) / 1e6
      this.lastBytes = { bytes, at: now }
      this.stats.bytes = this.pastBytes + bytes
      this.stats.rtt = pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null
    }
    if (video) Object.assign(this.stats, { fps: video.framesPerSecond ?? null, width: video.frameWidth ?? null, height: video.frameHeight ?? null })
    this.emit()
  }

  // ---------- comandos ----------

  sendCtl(m) { if (this.ctl?.readyState === 'open') this.ctl.send(JSON.stringify(m)) }
  // Posicoes: o canal rapido perde e embaralha pacotes, entao vao numeradas; cheio, descarta (a proxima substitui).
  sendMove(m) {
    if (this.move?.readyState !== 'open') return this.sendCtl(this.numbered(m))
    if (this.move.bufferedAmount < 16384) this.move.send(JSON.stringify(this.numbered(m)))
  }
  // Posicao que precisa chegar, e antes do clique que vem depois dela.
  sendPos(x, y) { this.sendCtl(this.numbered({ t: 'pos', x, y })) }
  sendClick(b, at) { this.sendCtl(this.numbered({ t: 'click', b, ...at })) }
  numbered(m) { return m.t === 'pos' || m.t === 'click' ? { ...m, i: ++this.pos } : m }

  sendText(text) {
    const chars = Array.from(text)
    for (let i = 0; i < chars.length; i += TEXT_CHUNK / 2) this.sendCtl({ t: 'text', s: chars.slice(i, i + TEXT_CHUNK / 2).join('') })
  }

  sendClip(text) { this.sendCtl({ t: 'clip', s: text.slice(0, MAX_CLIP) }) }

  setQuality(id) {
    this.quality = quality(id).id
    localStorage.setItem('visor.remoteQuality', this.quality)
    this.sendCtl({ t: 'quality', q: this.quality })
  }
  setAudio(on) { this.audioOn = on; this.audioAsked = true; this.sendCtl({ t: 'audio', on }) }
  setScreen(sourceId) { this.screen = sourceId; this.sendCtl({ t: 'screen', sourceId }) }

  // ---------- fim ----------

  // Fecha a conexao atual; imagem, informacoes e contagem de dados ficam (reconexao).
  closePc() {
    clearTimeout(this.timer)
    clearTimeout(this.dropTimer)
    clearInterval(this.beat)
    clearInterval(this.statsTimer)
    this.dropTimer = null
    this.audioAsked = false
    this.pastBytes += this.lastBytes?.bytes ?? 0
    this.lastBytes = null
    this.earlyIce = null
    this.pos = 0
    if (this.ctl) this.ctl.onclose = this.ctl.onopen = null
    const { pc } = this
    this.pc = this.ctl = this.move = null
    pc?.close()
  }

  disconnect() {
    if (this.target && !['idle', 'denied', 'busy', 'lost', 'failed'].includes(this.state)) {
      this.sendCtl({ t: 'release' })
      this.send('bye', { sid: this.sid })
    }
    this.closePc()
    this.reset()
    this.sid = this.liveSid = this.peer = null
    this.set('idle')
  }
}

// H264 primeiro quando este aparelho decodifica por hardware (VP8 por software em 1080p60 pesa e atrasa no celular).
async function preferHardware(transceiver) {
  try {
    const r = await navigator.mediaCapabilities.decodingInfo({ type: 'webrtc', video: { contentType: 'video/h264; profile-level-id=42e01f', width: 1920, height: 1080, bitrate: 5_000_000, framerate: 60 } })
    if (!r.supported || !r.powerEfficient) return
    const rank = (c) => (c.mimeType === 'video/H264' ? 0 : 1)
    transceiver.setCodecPreferences([...RTCRtpReceiver.getCapabilities('video').codecs].sort((a, b) => rank(a) - rank(b)))
  } catch { /* ordem padrao */ }
}
