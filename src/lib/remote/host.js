// PC controlado (desktop Windows). Ver docs/controle-remoto.md.
//
// Pareamento: cada aparelho tem um token aleatorio; aqui fica so o SHA-256. Aparelho novo espera aprovacao na tela do
// PC (os dois lados mostram o mesmo codigo). Midia: WebRTC 1 -> 1 com dois DataChannels abertos por quem controla:
//   'ctl'  (confiavel, em ordem): cliques, teclas, texto, roda, ajustes
//   'data' (confiavel): pedidos ao PC e arquivos (desk.js)
//   'move' (sem retransmissao, sem ordem): posicoes do mouse e, na volta, o cursor do PC
import { createIceLoader } from '../ice.js'
import { API_BASE } from '../env.js'
import { mungeRemote, preferCodecs } from '../quality.js'
import { readOutboundVideo } from '../screenStats.js'
import { AppAudioMixer } from '../appAudio.js'
import { captureNative } from '../nativeCapture.js'
import { Adapter } from '../adapt.js'
import { remoteBus } from './bus.js'
import { Desk } from './desk.js'
import { sendJson } from './transfer.js'
import { hostId, quality, readTrusted, sha256, writeTrusted } from './shared.js'

const loadIce = createIceLoader(`${API_BASE}/api/turn`)
const BEAT_MS = 12000           // sem sinal de quem controla (manda a cada 2 s)
const CONNECT_MS = 25000        // do aceite ate conectar
const PAUSED_MS = 10 * 60000    // celular em segundo plano: video parado, sessao guardada
const GONE_MS = 30000           // pausado e com a conexao caida: o app foi fechado, nao so escondido
const MAX_INPUT = 300_000       // caracteres por mensagem (a area de transferencia e a maior)
const SWEEP_MS = 10 * 60000     // arquivo pela metade depois do fim da sessao: tempo para reconectar e continuar
const MAX_CLIP = 60_000         // cabe numa mensagem do DataChannel (256 KB) mesmo com acentos e emoji

const width16x9 = (height) => Math.round(height * 16 / 9 / 2) * 2

export class RemoteHost {
  // api: ponte do Electron (window.visor.remote); bus e capture sao trocados na pagina de teste (#/remoto-teste).
  constructor({ uid, onChange, bus = null, api = window.visor?.remote, capture = null }) {
    this.uid = uid
    this.givenBus = bus
    this.api = api
    if (capture) this.capture = capture
    this.onChange = onChange
    this.id = hostId()
    this.pending = null // { from, sid, device, name, hash, code, timer }
    this.session = null
    this.screens = []
    this.closed = false
    this.outbox = [] // arquivos escolhidos no PC esperando o celular
    this.pcState = 'ok'
  }

  snapshot() {
    const s = this.session
    return {
      status: this.bus?.status ?? null,
      pending: this.pending ? { name: this.pending.name, code: this.pending.code } : null,
      session: s ? { name: s.name, connected: s.connected, quality: s.quality, audio: s.audio, screen: s.sourceId, files: !!s.desk } : null,
      waiting: this.outbox.length,
      trusted: readTrusted(),
    }
  }

  emit() { if (!this.closed) this.onChange?.(this.snapshot()) }

  async start() {
    void loadIce()
    const [name, screens] = await Promise.all([this.api.hostname().catch(() => 'PC'), this.api.displays().catch(() => [])])
    if (this.closed) return
    this.name = name
    this.screens = screens
    this.startedAt = Date.now()
    this.macs = await this.api.macs?.().catch(() => []) ?? []
    if (this.closed) return
    this.offSend = this.api.onSend?.((files) => this.sendFiles(files))
    this.bus = this.givenBus ?? remoteBus(this.uid)
    this.offMsg = (p) => this.onSignal(p)
    this.offStatus = () => this.emit()
    this.bus.handlers.add(this.offMsg)
    this.bus.statuses.add(this.offStatus)
    this.bus.track(this.meta())
    this.emit()
  }

  meta() {
    return {
      role: 'host', hostId: this.id, name: this.name, at: this.startedAt, busy: !!this.session, by: this.session?.device,
      screens: this.screens.map(({ sourceId, name, primary, width, height, x, y }) => ({ sourceId, name, primary, width, height, x, y })),
    }
  }

  stop() {
    this.end('bye', 'off')
    this.closed = true
    this.offSend?.()
    clearTimeout(this.sweep)
    this.api.pc?.('cancelall')
    clearTimeout(this.pending?.timer)
    this.pending = null
    if (!this.bus) return
    this.bus.untrack()
    this.bus.handlers.delete(this.offMsg)
    this.bus.statuses.delete(this.offStatus)
    this.bus.release()
    this.bus = null
  }

  reply(to, type, data) { this.bus?.send(to, type, { hostId: this.id, ...data }) }

  // ---------- sinalizacao e pareamento ----------

  async onSignal(p) {
    if (p.hostId !== this.id) return
    if (p.type === 'hello') return this.onHello(p)
    if (p.type === 'bye' && this.pending?.from === p.from) return this.dropPending()
    const s = this.session
    if (!s || p.from !== s.from || (p.sid && s.sid && p.sid !== s.sid)) return
    if (p.type === 'offer') return this.onOffer(s, p)
    if (p.type === 'ice' && p.candidate) return this.addIce(s, p.candidate)
    if (p.type === 'bye') this.end()
  }

  async onHello(p) {
    const device = String(p.device || '').slice(0, 32), name = String(p.name || 'Aparelho').slice(0, 40)
    const sid = typeof p.sid === 'string' ? p.sid.slice(0, 32) : null
    if (!device || typeof p.token !== 'string') return
    // Quem controla repete o pedido ate ter resposta: o mesmo pedido so repete a resposta.
    const repeated = (x) => sid && x?.from === p.from && x.sid === sid
    if (repeated(this.session)) return this.reply(p.from, 'ok', { sid, screens: this.meta().screens })
    if (repeated(this.pending)) return this.reply(p.from, 'pending', { sid, code: this.pending.code })

    const hash = await sha256(p.token)
    if (this.closed) return
    const trusted = readTrusted()
    const known = trusted.find((t) => t.device === device && t.hash === hash)
    const s = this.session
    // Outro aparelho so entra se a sessao atual nao estiver em uso de verdade (caiu ou esta em segundo plano).
    if (s && s.device !== device && (!known || (s.connected && !s.paused && p.take !== true))) return this.reply(p.from, 'busy', { sid })
    if (known) {
      writeTrusted(trusted.map((t) => (t === known ? { ...t, name, last: Date.now() } : t)))
      return this.accept({ from: p.from, sid, device, name })
    }
    if (this.pending) this.deny()
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0')
    this.pending = { from: p.from, sid, device, name, hash, code, timer: setTimeout(() => this.deny(), 60000) }
    this.reply(p.from, 'pending', { sid, code })
    // Janela escondida na bandeja: aparece para a aprovacao (remote.attention).
    if (window.visor?.remote?.attention) window.visor.remote.attention()
    else window.visor?.attention?.()
    this.emit()
  }

  dropPending() {
    const p = this.pending
    if (!p) return null
    clearTimeout(p.timer)
    this.pending = null
    this.emit()
    return p
  }

  approve() {
    const p = this.dropPending()
    if (!p) return
    writeTrusted([...readTrusted().filter((t) => t.device !== p.device), { device: p.device, name: p.name, hash: p.hash, at: Date.now(), last: Date.now() }])
    this.accept(p)
  }

  deny() {
    const p = this.dropPending()
    if (p) this.reply(p.from, 'denied', { sid: p.sid })
  }

  forget(device) {
    const key = readTrusted().find((t) => t.device === device)?.admin
    if (key) void this.api.pc?.('adminforget', { key })
    writeTrusted(readTrusted().filter((t) => t.device !== device))
    if (this.session?.device === device) this.end('bye', 'user')
    this.emit()
  }

  accept({ from, sid, device, name }) {
    const old = this.session
    clearTimeout(this.sweep)
    const s = { from, sid, device, name, connected: false, paused: false, quality: 'auto', audio: false, ice: [], lastPos: -1, since: Date.now(), lastBeat: Date.now() }
    this.session = s
    if (old) {
      // O mesmo aparelho reconectando (trocou de rede, voltou do bloqueio): a captura, o som e a tela continuam.
      const keep = old.device === device
      // Outro aparelho assumiu: quem estava fica sabendo, e a tela privada dele nao vale para o novo.
      if (!keep) { this.reply(old.from, 'bye', { sid: old.sid, reason: 'user' }); this.api.session(null) }
      if (keep) Object.assign(s, { stream: old.stream, screen: old.screen, sourceId: old.sourceId, displayId: old.displayId, mixer: old.mixer, audio: old.audio, quality: old.quality, estimate: old.estimate, privacy: old.privacy, resumed: true })
      this.release(old, keep)
    }
    s.beat = setInterval(() => this.tick(s), 1000)
    this.reply(from, 'ok', { sid, screens: this.meta().screens })
    this.bus.track(this.meta())
    this.emit()
  }

  // Encerra o que e da sessao; keep = a captura e o som passaram para a sessao nova.
  release(s, keep = false) {
    clearInterval(s.beat)
    clearTimeout(s.cursorTimer)
    s.offCursor?.()
    s.offEvent?.()
    s.offAdmin?.()
    s.desk?.close()
    if (s.pc) { s.pc.onconnectionstatechange = s.pc.onicecandidate = null; s.pc.close() }
    if (keep) return
    stopStream(s.stream)
    s.mixer?.close()
  }

  // reason (para quem controla decidir se reconecta): 'user' | 'off' | 'timeout' | 'error'
  end(signal, reason) {
    const s = this.session
    if (!s) return
    this.session = null
    this.release(s)
    if (signal) this.reply(s.from, signal, { sid: s.sid, reason })
    this.api.session(null)
    this.sweep = setTimeout(() => this.api.pc?.('cancelall'), SWEEP_MS)
    if (this.bus && !this.closed) this.bus.track(this.meta())
    this.emit()
  }

  // ---------- conexao ----------

  // Os candidatos do celular chegam logo atras da oferta, antes de existir uma conexao aqui (listar telas e buscar
  // servidores ICE leva centenas de ms). Guarda ate a descricao remota estar aplicada: perde-los deixava a conexao
  // depender so da ida PC -> celular e falhar em rede movel.
  addIce(s, candidate) {
    if (s.pc?.remoteDescription) s.pc.addIceCandidate(candidate).catch(() => {})
    else s.ice.push(candidate)
  }

  async onOffer(s, p) {
    if (s.pc) return
    try { await this.answer(s, p) } catch (error) {
      console.warn('[remote] offer:', error)
      if (this.session === s) this.end('bye', 'error')
    }
  }

  async answer(s, p) {
    const pc = s.pc = new RTCPeerConnection()
    const alive = () => this.session === s
    pc.onicecandidate = (e) => e.candidate && this.reply(s.from, 'ice', { sid: s.sid, candidate: e.candidate.toJSON() })
    pc.onconnectionstatechange = () => {
      if (!alive()) return
      // Queda: a sessao espera a reconexao ate o fim do batimento (tick), com a captura pronta.
      s.connected = pc.connectionState === 'connected'
      if (s.connected) s.downAt = null; else s.downAt ??= Date.now()
      if (s.connected) s.lastBeat = Date.now()
      this.emit()
    }
    pc.ondatachannel = ({ channel }) => {
      if (channel.label === 'data') {
        if (!this.api.pc) return
        s.desk = new Desk(channel, this.api, { gentle: () => !s.paused && !s.hidden, alive: () => { s.lastBeat = Date.now() }, onAdmin: (a) => this.allowAdmin(s, a) })
        channel.onopen = () => { this.info(s); this.flushFiles() }
        return
      }
      channel.onmessage = (e) => this.onInput(s, e.data, channel.label)
      if (channel.label === 'move') s.move = channel
      if (channel.label === 'ctl') {
        s.ctl = channel
        channel.onopen = () => this.info(s)
        if (channel.readyState === 'open') this.info(s)
      }
    }
    this.pcState = 'ok'
    s.offEvent = this.api.onEvent?.((e) => this.onEvent(s, e)) ?? null
    if (p.quality) s.quality = quality(p.quality).id
    const q = quality(s.quality)
    const [iceServers, screens] = await Promise.all([loadIce(), this.api.displays().catch(() => this.screens)])
    if (!alive()) return
    pc.setConfiguration({ iceServers })
    if (screens.length) this.screens = screens
    const start = s.estimate ? Math.min(q.bitrate, Math.max(300_000, s.estimate * 0.7)) : q.start
    await pc.setRemoteDescription({ type: 'offer', sdp: mungeRemote(p.sdp, { start, max: q.bitrate, audio: 160_000 }) })
    for (const c of s.ice.splice(0)) pc.addIceCandidate(c).catch(() => {})
    if (!alive()) return

    const of = (kind) => pc.getTransceivers().find((t) => t.receiver.track.kind === kind)
    const vt = of('video'), at = of('audio')
    vt.direction = 'sendonly'
    preferCodecs(vt)
    s.videoSender = vt.sender
    if (at) { at.direction = 'sendonly'; s.audioSender = at.sender; if (s.mixer) await at.sender.replaceTrack(s.mixer.track) }
    await pc.setLocalDescription(await pc.createAnswer())
    if (!alive()) return
    this.reply(s.from, 'answer', { sid: s.sid, sdp: pc.localDescription.sdp })

    // A captura abre com a conexao ja negociando (as duas coisas em paralelo).
    const wanted = this.screens.find((x) => x.sourceId === (p.screen ?? s.sourceId)) ?? this.screens.find((x) => x.primary) ?? this.screens[0]
    if (!wanted) throw new Error('sem telas')
    if (s.sourceId === wanted.sourceId && s.stream?.getVideoTracks()[0]?.readyState === 'live') {
      await this.api.session({ displayId: s.displayId })
      await s.videoSender.replaceTrack(s.stream.getVideoTracks()[0])
      this.watchTrack(s, s.stream)
    } else {
      stopStream(s.stream)
      s.stream = null
      await this.api.session({ displayId: wanted.displayId, device: s.resumed ? null : s.name })
      await this.show(s, wanted)
    }
    if (!alive()) return
    s.adapter = new Adapter(q)
    await this.tune(s)
    s.offAdmin = this.api.onAdminData?.((data) => s.desk?.admin(data)) ?? null
    s.offCursor = this.api.onCursor?.((c) => this.queueCursor(s, c)) ?? null
    this.info(s)
    this.emit()
  }

  // Aparelho pedindo para responder a avisos de administrador: o Windows pergunta na tela deste PC, com o codigo dele.
  async allowAdmin(s, { key }) {
    const r = await this.api.pc('adminsetup', { key, name: s.name })
    if (r?.error) throw new Error(r.error)
    writeTrusted(readTrusted().map((t) => (t.device === s.device ? { ...t, admin: key } : t)))
    this.emit()
    return true
  }
  // Tira de todos e remove o servico do Windows.
  async adminOff() {
    const r = await this.api.pc('adminoff')
    if (r?.error) return
    writeTrusted(readTrusted().map(({ admin: _, ...t }) => t))
    this.emit()
  }

  // Avisos do Windows (electron/remote.cjs): estado, campo de texto em foco, algo copiado.
  onEvent(s, e) {
    if (this.session !== s) return
    if (e.t === 'state') this.pcState = e.state
    if (e.t !== 'clip') return sendJson(s.ctl, e)
    if (!s.sync || s.paused) return
    if (e.text) sendJson(s.ctl, { t: 'clip', s: e.text.slice(0, MAX_CLIP), auto: true })
    else sendJson(s.ctl, { t: 'copied', kind: e.image ? 'image' : 'files', count: e.files?.length ?? 1 })
  }

  // Do PC para o celular: arrastado para o Visor, escolhido aqui ou pelo "Enviar para" do Windows.
  sendFiles(files) {
    this.outbox.push(...files)
    this.flushFiles()
    this.emit()
  }
  flushFiles() {
    if (this.outbox.length && this.session?.desk?.send({ t: 'push', files: this.outbox })) { this.outbox = []; this.emit() }
  }

  // Captura Rust (WGC) sem o cursor: ~40 ms a menos que a do Chromium e 60 fps estaveis; o cursor vai a parte e quem
  // controla o desenha na hora. Indisponivel: Chromium, com o cursor no video.
  async capture(sourceId, fps = 60) {
    if (window.visor?.captureAvailable && await window.visor.captureAvailable().catch(() => false)) {
      try {
        const native = await captureNative(sourceId, { width: 1920, height: 1080, fps, cursor: false })
        const stream = new MediaStream([native.track])
        stream.visorNative = native
        stream.visorCursor = 'overlay'
        return stream
      } catch (error) { console.warn('[remote] captura nativa:', error.message) }
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxWidth: 1920, maxHeight: 1080, maxFrameRate: 60, minFrameRate: 5 } },
    })
    stream.visorCursor = 'video'
    return stream
  }

  // Poe uma tela no ar. A sessao pode acabar durante a abertura: a captura nova nao pode ficar solta.
  async show(s, screen) {
    const stream = await this.capture(screen.sourceId)
    if (this.session !== s) { stopStream(stream); return false }
    const video = stream.getVideoTracks()[0]
    video.contentHint = 'detail'
    await s.videoSender.replaceTrack(video)
    const old = s.stream
    Object.assign(s, { stream, sourceId: screen.sourceId, displayId: screen.displayId })
    if (old && old !== stream) stopStream(old)
    this.watchTrack(s, stream)
    return true
  }

  // A fonte acabou por fora (monitor desligado ou desconectado, driver reiniciado): abre de novo enquanto houver sessao.
  watchTrack(s, stream) {
    stream.getVideoTracks()[0].addEventListener('ended', async () => {
      for (let wait = 500; this.session === s && s.stream === stream; wait = Math.min(5000, wait * 2)) {
        await new Promise((r) => setTimeout(r, wait))
        if (this.session !== s || s.stream !== stream) return
        this.screens = await this.api.displays().catch(() => this.screens)
        const screen = this.screens.find((x) => x.sourceId === s.sourceId) ?? this.screens.find((x) => x.primary) ?? this.screens[0]
        if (!screen || !await this.show(s, screen).catch(() => false)) continue
        await this.api.display(s.displayId)
        await this.tune(s)
        this.info(s)
      }
    }, { once: true })
  }

  setScreen(s, sourceId) {
    // Trocas em fila: dois toques rapidos nao abrem duas capturas ao mesmo tempo.
    s.switching = (s.switching ?? Promise.resolve()).then(async () => {
      const screen = this.screens.find((x) => x.sourceId === sourceId)
      if (this.session !== s || !screen || screen.sourceId === s.sourceId || !s.stream) return
      if (await this.show(s, screen)) {
        await this.api.display(screen.displayId)
        await this.tune(s)
      }
    }).catch((error) => console.warn('[remote] tela:', error.message)).then(() => { this.info(s); this.emit() })
    return s.switching
  }

  // ---------- qualidade ----------

  async tune(s) {
    const { videoSender: sender, stream } = s
    if (!sender || !stream || this.session !== s) return
    const q = quality(s.quality), tier = s.adapter?.tier ?? q
    // O motor nativo reduz na GPU e entrega no tamanho certo; nos outros casos quem reduz e o WebRTC.
    const native = stream.visorNative
    const source = native ? tier.height : stream.getVideoTracks()[0].getSettings().height || 1080
    native?.setPreset({ width: width16x9(tier.height), height: tier.height, fps: s.paused || s.hidden ? 2 : tier.fps })?.catch?.(() => {})
    await setEncoding(sender, {
      active: !s.paused && !s.hidden, maxBitrate: q.bitrate, maxFramerate: tier.fps, scaleResolutionDownBy: Math.max(1, source / tier.height),
      priority: 'high', networkPriority: 'high',
    }, 'maintain-resolution')
    if (s.audioSender?.track) await setEncoding(s.audioSender, { maxBitrate: q.audio })
  }

  async tick(s) {
    if (this.session !== s) return
    const now = Date.now()
    const limit = !s.connected && now - s.since < CONNECT_MS ? CONNECT_MS : s.paused ? PAUSED_MS : BEAT_MS
    if (now - s.lastBeat > limit || (s.paused && s.downAt && now - s.downAt > GONE_MS)) return this.end('bye', 'timeout')
    if (!s.connected || s.paused || s.hidden || s.sampling) return
    // O canal do cursor perde pacotes: repete a posicao parada para quem controla nunca ficar com uma errada.
    if (s.cursor && performance.now() - (s.cursorAt ?? 0) > 900) this.queueCursor(s, s.cursor)
    s.sampling = true
    try {
      const report = await s.pc.getStats()
      const sample = readOutboundVideo(report, s.report)
      s.report = report
      if (this.session !== s || !sample || !s.adapter) return
      if (sample.uplink > 0) s.estimate = sample.uplink
      if (s.adapter.update({ available: sample.uplink, sent: (sample.kbps ?? 0) * 1000, limit: sample.limit, capture: sample.capture, fps: sample.fps })) await this.tune(s)
    } catch { /* conexao fechando */ } finally { s.sampling = false }
  }

  info(s) {
    if (this.session !== s || s.ctl?.readyState !== 'open' || !s.stream) return
    s.ctl.send(JSON.stringify({ t: 'info', name: this.name, screens: this.meta().screens, screen: s.sourceId, quality: s.quality, audio: s.audio, cursor: s.stream.visorCursor ?? 'video',
      ...(s.desk ? { caps: ['desk', 'edit', 'sync', 'privacy', ...(this.api.adminSend ? ['admin'] : [])], macs: this.macs, state: this.pcState, privacy: !!s.privacy } : {}) }))
  }

  // O helper relata o cursor a ~250 Hz; em rede movel isso custava ~0,3 Mb/s. Vai so a posicao mais nova, a 60 Hz
  // (30 em Dados). Forma nova ou parada: o ultimo valor sempre e enviado.
  queueCursor(s, c) {
    s.cursor = c
    if (s.cursorTimer || this.session !== s) return
    const gap = s.quality === 'dados' ? 33 : 16
    const flush = () => {
      s.cursorTimer = 0
      if (this.session !== s || s.paused || s.move?.readyState !== 'open' || s.move.bufferedAmount > 8192) return
      s.cursorAt = performance.now()
      s.move.send(JSON.stringify({ t: 'cur', x: s.cursor.x, y: s.cursor.y, k: s.cursor.k }))
    }
    const wait = gap - (performance.now() - (s.cursorAt ?? -Infinity))
    if (wait <= 0) flush()
    else s.cursorTimer = setTimeout(flush, wait)
  }

  // ---------- comandos ----------

  async onInput(s, raw, label) {
    if (this.session !== s || typeof raw !== 'string' || raw.length > MAX_INPUT) return
    let m
    try { m = JSON.parse(raw) } catch { return }
    if (!m || typeof m !== 'object') return
    s.lastBeat = Date.now()
    // Posicoes numeradas: 'move' nao garante ordem, e uma atrasada puxaria o cursor para tras (ou arrastaria um clique).
    if (Number.isFinite(m.i)) {
      if (label === 'move' && m.i <= s.lastPos) return
      s.lastPos = Math.max(s.lastPos, m.i)
    }
    const { input } = this.api
    switch (m.t) {
      case 'hb': return
      case 'pos': case 'rel': case 'btn': case 'wheel': case 'key': case 'text': case 'lock': case 'release': return input(m)
      case 'click': {
        if (typeof m.x === 'number') input({ t: 'pos', x: m.x, y: m.y })
        const b = [0, 1, 2].includes(m.b) ? m.b : 0
        for (let i = 0; i < (m.n === 2 ? 2 : 1); i++) { input({ t: 'btn', b, d: 1 }); input({ t: 'btn', b, d: 0 }) }
        return
      }
      case 'combo': {
        const vks = Array.isArray(m.vks) ? m.vks.slice(0, 5) : []
        for (const vk of vks) input({ t: 'key', vk, d: 1 })
        for (const vk of [...vks].reverse()) input({ t: 'key', vk, d: 0 })
        return
      }
      case 'bye': return this.end() // pagina fechada
      case 'pause': {
        s.paused = !!m.on
        if (s.paused) input({ t: 'release' })
        return this.tune(s)
      }
      case 'adm': if (typeof m.d === 'string') this.api.adminSend?.(m.d ? fromB64(m.d) : null); return
      case 'video': { s.hidden = !m.on; return this.tune(s) }
      case 'sync': s.sync = !!m.on; return
      case 'edit': return this.api.edit?.(!!m.on)
      case 'privacy': s.privacy = !!m.on; return this.api.privacy?.(s.privacy)
      case 'quality': {
        s.quality = quality(m.q).id
        s.adapter?.configure(quality(s.quality))
        await this.tune(s)
        return this.info(s)
      }
      case 'audio': return this.setAudio(s, !!m.on)
      case 'screen': return this.setScreen(s, m.sourceId)
      case 'clip': if (typeof m.s === 'string') await this.api.clipboard(m.s); return
      case 'getclip': {
        const text = await this.api.clipboard(null)
        if (s.ctl?.readyState === 'open') s.ctl.send(JSON.stringify({ t: 'clip', s: String(text ?? '').slice(0, MAX_CLIP) }))
      }
    }
  }

  async setAudio(s, on) {
    if (!s.audioSender || s.audioBusy) return
    s.audioBusy = true
    try {
      if (on && !s.mixer) {
        const mixer = new AppAudioMixer(1)
        try { await mixer.set([{ pid: await window.visor.selfPid(), exclude: true }]) } catch { mixer.close(); return }
        if (this.session !== s) { mixer.close(); return }
        s.mixer = mixer
        await s.audioSender.replaceTrack(mixer.track)
      } else if (!on && s.mixer) {
        await s.audioSender.replaceTrack(null)
        s.mixer.close()
        s.mixer = null
      }
    } finally {
      s.audioBusy = false
      s.audio = !!s.mixer
    }
    await this.tune(s)
    this.info(s)
    this.emit()
  }
}

async function setEncoding(sender, values, degradation) {
  const params = sender.getParameters()
  if (!params.encodings?.length) params.encodings = [{}]
  Object.assign(params.encodings[0], values)
  if (degradation) params.degradationPreference = degradation
  try { await sender.setParameters(params) } catch {
    delete params.degradationPreference
    await sender.setParameters(params).catch(() => {})
  }
}

const fromB64 = (text) => { try { return Uint8Array.from(atob(text), (c) => c.charCodeAt(0)) } catch { return new Uint8Array(0) } }

function stopStream(stream) {
  if (!stream) return
  stream.getTracks().forEach((t) => t.stop())
  stream.visorNative?.stop()
}
