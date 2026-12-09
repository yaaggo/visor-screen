// Controle remoto do proprio PC (mesma conta). Somente desktop Windows recebe controle (host);
// qualquer Visor (celular, app Android, navegador, outro PC) pode controlar (controller).
//
// Sinalizacao: canal Realtime privado `remote:<uid>` (RLS: so o proprio usuario, e por enquanto so a conta yago).
//   presenca: o host publica { role:'host', hostId, name, screens } (o controller so le)
//   broadcast 'rc' { from, to, type, ... }:
//     hello {device, token, name}  -> host responde ok | pending {code} | denied | busy
//     offer/answer/ice/bye
// Pareamento: cada aparelho tem um token aleatorio; o host guarda o hash. Aparelho novo so entra depois de
// aprovado na tela do PC (os dois mostram o mesmo codigo). Com o hash salvo, conecta sem perguntar.
// Midia: WebRTC 1 -> 1, video da tela (+ audio opcional) do host; dois RTCDataChannel do controller:
//   'ctl' (confiavel, ordenado): cliques, teclas, texto, roda, ajustes
//   'move' (sem retransmissao): movimentos do mouse e posicao do cursor vinda do host
import { createIceLoader } from './ice.js'
import { API_BASE } from './env.js'
import { endpointId } from './presence.js'
import { mungeAnswer } from './quality.js'
import { AppAudioMixer } from './appAudio.js'
import { captureNative } from './nativeCapture.js'

export { REMOTE_USERS, remoteAllowed } from './remoteUsers.js'

const loadIce = createIceLoader(`${API_BASE}/api/turn`)

// Resolucao nativa (texto nitido) exceto em Dados; a qualidade muda o teto de bits e o fps. Sob pouca banda o
// WebRTC derruba fps antes da resolucao (maintain-resolution), como o AnyDesk.
export const QUALITIES = [
  { id: 'dados', label: 'Dados', height: 720, fps: 30, bitrate: 1_200_000, audio: 48_000 },
  { id: 'auto', label: 'Equilibrado', height: 1080, fps: 60, bitrate: 5_000_000, audio: 96_000 },
  { id: 'wifi', label: 'Wi-Fi', height: 1080, fps: 60, bitrate: 15_000_000, audio: 160_000 },
]
export const quality = (id) => QUALITIES.find((q) => q.id === id) ?? QUALITIES[1]
const onCellular = () => navigator.connection?.type === 'cellular' || navigator.connection?.saveData
export const defaultQuality = () => localStorage.getItem('visor.remoteQuality') || (onCellular() ? 'dados' : 'auto')

// Estimativa de dados por hora (MB) para a qualidade: teto de video + audio opcional + ~6% de cabecalhos IP/UDP/RTP.
// Tela parada gasta bem menos que o teto (o encoder so manda o que muda).
export function estimateMBh(q, audio = false) {
  const bps = (q.bitrate + (audio ? q.audio : 0)) * 1.06
  return Math.round(bps * 3600 / 8 / 1e6)
}

const rid = () => Math.random().toString(36).slice(2, 10)
const sha256 = async (text) => {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('')

// Identidade deste aparelho como controller (token secreto que o host aprova uma vez).
export function deviceIdentity() {
  let id = localStorage.getItem('visor.remoteDevice')
  let token = localStorage.getItem('visor.remoteToken')
  if (!id || !token) {
    id = randomHex(8); token = randomHex(32)
    localStorage.setItem('visor.remoteDevice', id)
    localStorage.setItem('visor.remoteToken', token)
  }
  return { id, token, name: deviceName() }
}

export function deviceName() {
  const saved = localStorage.getItem('visor.remoteDeviceName')
  if (saved) return saved
  const ua = navigator.userAgent
  const android = ua.match(/Android[^;]*;\s*([^;)]+?)(?:\s+Build|\))/)
  if (android?.[1] && !/^(K|wv)$/.test(android[1].trim())) return android[1].trim().slice(0, 32)
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return 'Android'
  if (window.visor?.desktop) return 'Visor PC'
  return /Windows/.test(ua) ? 'Navegador Windows' : /Mac/.test(ua) ? 'Navegador Mac' : 'Navegador'
}

// ---------- canal compartilhado (host e controller no mesmo app usam o mesmo topico) ----------
const buses = new Map()

function remoteBus(supabase, uid) {
  const topic = `remote:${uid}`
  let bus = buses.get(topic)
  if (bus) { bus.users++; return bus }
  bus = {
    users: 1, self: endpointId, ch: null, status: null, handlers: new Set(), syncs: new Set(), statuses: new Set(), presence: null, timer: 0, closed: false,
    open() {
      if (bus.closed) return
      const ch = supabase.channel(topic, { config: { private: true, broadcast: { self: false }, presence: { key: endpointId, enabled: true } } })
      bus.ch = ch
      ch.on('broadcast', { event: 'rc' }, ({ payload }) => {
        if (bus.ch !== ch || !payload || (payload.to !== endpointId && payload.to !== '*')) return
        for (const h of bus.handlers) h(payload)
      }).on('presence', { event: 'sync' }, () => {
        if (bus.ch !== ch) return
        const state = ch.presenceState()
        for (const s of bus.syncs) s(state)
      }).subscribe((status) => {
        if (bus.ch !== ch) return
        bus.status = status
        if (status === 'SUBSCRIBED' && bus.presence) ch.track(bus.presence)
        for (const s of bus.statuses) s(status)
        if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          bus.ch = null
          supabase.removeChannel(ch)
          clearTimeout(bus.timer)
          bus.timer = setTimeout(() => bus.open(), 4000)
        }
      })
    },
    send(to, type, data = {}) {
      return bus.ch?.send({ type: 'broadcast', event: 'rc', payload: { from: endpointId, to, type, ...data } })
    },
    track(meta) {
      bus.presence = meta
      if (bus.status === 'SUBSCRIBED') return bus.ch?.track(meta)
    },
    untrack() {
      bus.presence = null
      if (bus.status === 'SUBSCRIBED') return bus.ch?.untrack()
    },
    state() { return bus.ch?.presenceState() ?? {} },
    release() {
      if (--bus.users > 0) return
      bus.closed = true
      clearTimeout(bus.timer)
      buses.delete(topic)
      if (bus.ch) supabase.removeChannel(bus.ch)
      bus.ch = null
    },
  }
  buses.set(topic, bus)
  bus.open()
  return bus
}

export const hostsIn = (state) => Object.entries(state).flatMap(([key, metas]) => {
  const m = metas[metas.length - 1]
  return m?.role === 'host' ? [{ key, ...m }] : []
})

// ---------- HOST (desktop) ----------
const TRUST_KEY = 'visor.remoteTrusted'
export const readTrusted = () => { try { return JSON.parse(localStorage.getItem(TRUST_KEY)) || [] } catch { return [] } }
const writeTrusted = (list) => localStorage.setItem(TRUST_KEY, JSON.stringify(list))
export function hostId() {
  let id = localStorage.getItem('visor.remoteHostId')
  if (!id) { id = randomHex(8); localStorage.setItem('visor.remoteHostId', id) }
  return id
}

export class RemoteHost {
  // api: ponte do Electron (window.visor.remote); bus e capture sao trocados na pagina de teste (#/remoto-teste).
  constructor({ supabase, uid, onChange, bus = null, api = window.visor?.remote, capture = null }) {
    this.supabase = supabase
    this.givenBus = bus
    this.api = api
    if (capture) this.capture = capture
    this.uid = uid
    this.onChange = onChange
    this.id = hostId()
    this.pending = null // { from, device, name, tokenHash, code, timer }
    this.session = null // { from, device, name, pc, ctl, move, stream, sourceId, displayId, quality, audio, mixer }
    this.screens = []
    this.closed = false
  }

  snapshot() {
    const s = this.session
    return {
      status: this.bus?.status ?? null,
      pending: this.pending ? { name: this.pending.name, code: this.pending.code } : null,
      session: s ? { name: s.name, connected: s.connected, quality: s.quality, audio: s.audio, screen: s.sourceId } : null,
      trusted: readTrusted(),
    }
  }

  emit() { if (!this.closed) this.onChange?.(this.snapshot()) }

  async start() {
    const name = await this.api.hostname().catch(() => 'PC')
    this.screens = await this.api.displays().catch(() => [])
    if (this.closed) return
    this.name = name
    this.bus = this.givenBus ?? remoteBus(this.supabase, this.uid)
    this.offMsg = (p) => this.onSignal(p)
    this.offStatus = () => this.emit()
    this.bus.handlers.add(this.offMsg)
    this.bus.statuses.add(this.offStatus)
    this.bus.track(this.meta())
    this.emit()
  }

  meta() {
    return { role: 'host', hostId: this.id, name: this.name, screens: this.screens.map(({ sourceId, name, primary, width, height }) => ({ sourceId, name, primary, width, height })), busy: !!this.session }
  }

  stop() {
    this.closed = true
    this.end('bye')
    if (this.pending) clearTimeout(this.pending.timer)
    this.pending = null
    if (this.bus) {
      this.bus.untrack()
      this.bus.handlers.delete(this.offMsg)
      this.bus.statuses.delete(this.offStatus)
      this.bus.release()
      this.bus = null
    }
  }

  async onSignal(p) {
    if (p.hostId !== this.id) return
    if (p.type === 'hello') return this.onHello(p)
    const s = this.session
    if (!s || p.from !== s.from) return
    if (p.type === 'offer') return this.onOffer(p)
    if (p.type === 'ice' && p.candidate) s.pc?.addIceCandidate(p.candidate).catch(() => {})
    if (p.type === 'bye') this.end()
  }

  async onHello(p) {
    if (p.hostId !== this.id) return
    const device = String(p.device || '').slice(0, 32), name = String(p.name || 'Aparelho').slice(0, 40)
    if (!device || typeof p.token !== 'string') return
    if (this.session && this.session.device !== device) return this.bus.send(p.from, 'busy', { hostId: this.id })
    const hash = await sha256(p.token)
    const known = readTrusted().find((t) => t.device === device && t.hash === hash)
    if (known) {
      writeTrusted(readTrusted().map((t) => t === known || (t.device === device && t.hash === hash) ? { ...t, name, last: Date.now() } : t))
      return this.accept(p.from, device, name)
    }
    // Aparelho novo: aprovacao na tela do PC.
    if (this.pending) { clearTimeout(this.pending.timer); this.bus.send(this.pending.from, 'denied', { hostId: this.id }) }
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0')
    this.pending = { from: p.from, device, name, hash, code, timer: setTimeout(() => this.deny(), 60000) }
    this.bus.send(p.from, 'pending', { hostId: this.id, code })
    // Janela escondida na bandeja: aparece para a aprovacao (remote.attention); sem ela, so pisca.
    if (window.visor?.remote?.attention) window.visor.remote.attention()
    else window.visor?.attention?.()
    this.emit()
  }

  approve() {
    const p = this.pending
    if (!p) return
    clearTimeout(p.timer)
    this.pending = null
    writeTrusted([...readTrusted().filter((t) => t.device !== p.device), { device: p.device, name: p.name, hash: p.hash, at: Date.now(), last: Date.now() }])
    this.accept(p.from, p.device, p.name)
  }

  deny() {
    const p = this.pending
    if (!p) return
    clearTimeout(p.timer)
    this.pending = null
    this.bus?.send(p.from, 'denied', { hostId: this.id })
    this.emit()
  }

  forget(device) {
    writeTrusted(readTrusted().filter((t) => t.device !== device))
    if (this.session?.device === device) this.end('bye')
    this.emit()
  }

  accept(from, device, name) {
    if (this.session) this.end()
    this.session = { from, device, name, connected: false, quality: 'auto', audio: false, lastBeat: Date.now() }
    this.bus.send(from, 'ok', { hostId: this.id, screens: this.meta().screens })
    this.bus.track(this.meta())
    this.emit()
  }

  // Captura Rust (WGC) sem o cursor: ~40 ms a menos que a do Chromium e 60 fps estaveis; o cursor vai a parte
  // (onCursor) e o controle o desenha na hora. Ocupada (transmissao Rust na call) ou indisponivel: Chromium com cursor.
  async capture(sourceId) {
    if (window.visor?.captureAvailable && await window.visor.captureAvailable().catch(() => false)) {
      try {
        const native = await captureNative(sourceId, { width: 1920, height: 1080, fps: 60, cursor: false })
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

  async onOffer(p) {
    try { await this.answer(p) } catch (error) {
      console.warn('[remote] offer:', error)
      this.end('bye')
    }
  }

  async answer(p) {
    const s = this.session
    if (s.pc) { s.pc.close(); stopStream(s.stream) }
    this.screens = await this.api.displays().catch(() => this.screens)
    if (this.session !== s) return
    const screen = this.screens.find((x) => x.sourceId === p.screen) ?? this.screens.find((x) => x.primary) ?? this.screens[0]
    if (!screen) return this.end('bye')
    s.quality = quality(p.quality).id
    const pc = new RTCPeerConnection({ iceServers: await loadIce() })
    s.pc = pc
    pc.onicecandidate = (e) => e.candidate && this.bus?.send(s.from, 'ice', { hostId: this.id, candidate: e.candidate.toJSON() })
    pc.onconnectionstatechange = () => {
      if (s.pc !== pc) return
      s.connected = pc.connectionState === 'connected'
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.end()
      this.emit()
    }
    pc.ondatachannel = ({ channel }) => {
      channel.onmessage = (e) => this.onInput(e.data)
      if (channel.label === 'ctl') { s.ctl = channel; channel.onopen = () => this.info() }
      if (channel.label === 'move') s.move = channel
      if (channel.readyState === 'open' && channel.label === 'ctl') this.info()
    }
    await pc.setRemoteDescription({ type: 'offer', sdp: p.sdp })
    const stream = await this.capture(screen.sourceId)
    const video = stream.getVideoTracks()[0]
    video.contentHint = 'detail'
    s.stream = stream
    s.sourceId = screen.sourceId
    s.displayId = screen.displayId
    const [vt, at] = [pc.getTransceivers().find((t) => t.receiver.track.kind === 'video'), pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio')]
    vt.direction = 'sendonly'
    await vt.sender.replaceTrack(video)
    if (at) at.direction = 'sendonly'
    s.videoSender = vt.sender
    s.audioSender = at?.sender ?? null
    const caps = RTCRtpSender.getCapabilities?.('video')?.codecs
    if (caps && vt.setCodecPreferences) {
      const order = ['video/H264', 'video/VP9', 'video/AV1', 'video/VP8']
      const rank = (c) => { const i = order.indexOf(c.mimeType); return i < 0 ? 99 : i }
      try { vt.setCodecPreferences([...caps].sort((a, b) => rank(a) - rank(b))) } catch { /* ordem padrao */ }
    }
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    const q = quality(s.quality)
    // Teto do Opus na SDP: o maior da tabela; cada qualidade limita pelo sender.
    const sdp = mungeAnswer(pc.localDescription.sdp, q.bitrate).replace(/maxaveragebitrate=\d+/g, 'maxaveragebitrate=160000')
    this.bus.send(s.from, 'answer', { hostId: this.id, sdp })
    await this.api.session({ displayId: s.displayId, device: s.name })
    await this.tune()
    clearInterval(s.beat)
    s.offCursor?.()
    s.offCursor = this.api.onCursor?.((c) => this.sendCursor(s, c)) ?? null
    s.beat = setInterval(() => this.tick(), s.offCursor ? 1000 : 66)
    this.emit()
  }

  async tune() {
    const s = this.session
    if (!s?.videoSender) return
    const q = quality(s.quality)
    const params = s.videoSender.getParameters()
    if (!params.encodings?.length) params.encodings = [{}]
    const h = s.stream?.getVideoTracks()[0]?.getSettings().height || 1080
    Object.assign(params.encodings[0], { maxBitrate: q.bitrate, maxFramerate: q.fps, scaleResolutionDownBy: Math.max(1, h / q.height), priority: 'high', networkPriority: 'high' })
    params.degradationPreference = 'maintain-resolution'
    s.stream?.visorNative?.setPreset({ width: 1920, height: 1080, fps: q.fps }).catch?.(() => {})
    try { await s.videoSender.setParameters(params) } catch { delete params.degradationPreference; await s.videoSender.setParameters(params).catch(() => {}) }
    if (s.audioSender?.track) {
      const ap = s.audioSender.getParameters()
      if (!ap.encodings?.length) ap.encodings = [{}]
      ap.encodings[0].maxBitrate = q.audio
      await s.audioSender.setParameters(ap).catch(() => {})
    }
  }

  info() {
    const s = this.session
    if (!s?.ctl || s.ctl.readyState !== 'open') return
    s.ctl.send(JSON.stringify({ t: 'info', name: this.name, screens: this.meta().screens, screen: s.sourceId, quality: s.quality, audio: s.audio, cursor: s.stream?.visorCursor ?? 'video' }))
  }

  // Cursor do PC assim que muda (helper a ~250 Hz), no canal sem retransmissao.
  sendCursor(s, c) {
    if (this.session !== s || s.move?.readyState !== 'open' || s.move.bufferedAmount > 8192) return
    s.cx = c.x; s.cy = c.y
    s.move.send(JSON.stringify({ t: 'cur', x: c.x, y: c.y, k: c.k }))
  }

  // ~15 Hz: posicao do cursor para o controller acompanhar o zoom; e o batimento do controller.
  async tick() {
    const s = this.session
    if (!s) return
    if (Date.now() - s.lastBeat > 12000) return this.end('bye')
    if (!s.offCursor && s.move?.readyState === 'open' && s.move.bufferedAmount < 4096) {
      const c = await this.api.cursor?.().catch(() => null)
      if (c && (c.x !== s.cx || c.y !== s.cy)) { s.cx = c.x; s.cy = c.y; s.move.send(JSON.stringify({ t: 'cur', x: c.x, y: c.y })) }
    }
  }

  async onInput(raw) {
    const s = this.session
    if (!s || typeof raw !== 'string' || raw.length > 4096) return
    let m
    try { m = JSON.parse(raw) } catch { return }
    s.lastBeat = Date.now()
    const input = this.api.input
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
      case 'quality': s.quality = quality(m.q).id; await this.tune(); return this.info()
      case 'audio': return this.setAudio(!!m.on)
      case 'screen': return this.setScreen(m.sourceId)
      case 'clip': if (typeof m.s === 'string') await this.api.clipboard(m.s); return
      case 'getclip': {
        const text = await this.api.clipboard(null)
        if (s.ctl?.readyState === 'open') s.ctl.send(JSON.stringify({ t: 'clip', s: String(text ?? '').slice(0, 60000) }))
        return
      }
    }
  }

  async setAudio(on) {
    const s = this.session
    if (!s?.audioSender) return
    if (on && !s.mixer) {
      const mixer = new AppAudioMixer(1)
      try {
        const selfPid = await window.visor.selfPid()
        await mixer.set([{ pid: selfPid, exclude: true }])
      } catch { mixer.close(); return }
      if (this.session !== s) { mixer.close(); return }
      s.mixer = mixer
      await s.audioSender.replaceTrack(mixer.track)
    } else if (!on && s.mixer) {
      await s.audioSender.replaceTrack(null)
      s.mixer.close()
      s.mixer = null
    }
    s.audio = !!s.mixer
    await this.tune()
    this.info()
    this.emit()
  }

  async setScreen(sourceId) {
    const s = this.session
    const screen = this.screens.find((x) => x.sourceId === sourceId)
    if (!s?.videoSender || !screen || screen.sourceId === s.sourceId) return
    // Uma captura nativa por vez: solta a atual antes de abrir a da outra tela.
    const old = s.stream
    stopStream(old)
    const stream = await this.capture(screen.sourceId).catch(() => null)
    if (!stream || this.session !== s) { stopStream(stream); return }
    const video = stream.getVideoTracks()[0]
    video.contentHint = 'detail'
    await s.videoSender.replaceTrack(video)
    s.stream = stream
    s.sourceId = screen.sourceId
    s.displayId = screen.displayId
    await this.api.display(screen.displayId)
    await this.tune()
    this.info()
    this.emit()
  }

  end(signal) {
    const s = this.session
    if (!s) return
    this.session = null
    clearInterval(s.beat)
    s.offCursor?.()
    if (signal) this.bus?.send(s.from, signal, { hostId: this.id })
    s.pc?.close()
    stopStream(s.stream)
    s.mixer?.close()
    this.api.session(null)
    if (this.bus && !this.closed) this.bus.track(this.meta())
    this.emit()
  }
}

// Desenha cada quadro recebido num canvas assim que decodifica. O <video> do Chromium segura ~1-2 quadros para
// suavizar a reproducao (medido: ~30 ms a mais); aqui so o quadro mais novo e desenhado (maxBufferSize 1) num
// canvas 'desynchronized' (baixa latencia). Sem MediaStreamTrackProcessor: null (a pagina usa o <video>).
export function renderLowLatency(stream, canvas, onSize) {
  const track = stream?.getVideoTracks()[0]
  if (!track || typeof MediaStreamTrackProcessor === 'undefined') return null
  let reader
  try { reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader() } catch { return null }
  const ctx = canvas.getContext('2d', { desynchronized: true, alpha: false })
  let stopped = false
  ;(async () => {
    while (!stopped) {
      let r
      try { r = await reader.read() } catch { break }
      if (r.done) break
      const f = r.value
      if (stopped) { f.close(); break }
      if (canvas.width !== f.displayWidth || canvas.height !== f.displayHeight) {
        canvas.width = f.displayWidth
        canvas.height = f.displayHeight
        onSize?.(f.displayWidth, f.displayHeight)
      }
      ctx.drawImage(f, 0, 0)
      f.close()
    }
  })()
  return () => { stopped = true; reader.cancel().catch(() => {}) }
}

async function hardwareH264() {
  try {
    const r = await navigator.mediaCapabilities?.decodingInfo({ type: 'webrtc', video: { contentType: 'video/h264; profile-level-id=42e01f', width: 1920, height: 1080, bitrate: 5_000_000, framerate: 60 } })
    return !!(r?.supported && r.powerEfficient)
  } catch { return false }
}

function stopStream(stream) {
  if (!stream) return
  stream.getTracks().forEach((t) => t.stop())
  stream.visorNative?.stop()
}

// ---------- CONTROLLER (qualquer aparelho) ----------
export class RemoteClient {
  constructor({ supabase, uid, onChange, bus = null }) {
    this.supabase = supabase
    this.givenBus = bus
    this.uid = uid
    this.onChange = onChange
    this.me = deviceIdentity()
    this.hosts = []
    this.state = 'idle' // idle | asking | pending | connecting | live | denied | busy | lost | failed
    this.code = null
    this.target = null
    this.stream = null
    this.info = null
    this.cursor = null
    this.stats = { bytes: 0, mbps: 0, rtt: null, fps: null, width: null, height: null }
    this.clip = null
    this.closed = false
  }

  emit() {
    if (this.closed) return
    this.onChange?.({ status: this.bus?.status ?? null, hosts: this.hosts, state: this.state, code: this.code, target: this.target, stream: this.stream, info: this.info, stats: { ...this.stats }, clip: this.clip })
  }

  start() {
    this.bus = this.givenBus ?? remoteBus(this.supabase, this.uid)
    const ownHost = window.visor?.desktop && !this.givenBus ? localStorage.getItem('visor.remoteHostId') : null
    this.onSync = (state) => { this.hosts = hostsIn(state).filter((h) => h.hostId !== ownHost); this.emit() }
    this.onMsg = (p) => this.onSignal(p)
    this.onStatus = () => this.emit()
    this.bus.syncs.add(this.onSync)
    this.bus.handlers.add(this.onMsg)
    this.bus.statuses.add(this.onStatus)
    this.onSync(this.bus.state())
  }

  stop() {
    this.disconnect()
    this.closed = true
    if (!this.bus) return
    this.bus.syncs.delete(this.onSync)
    this.bus.handlers.delete(this.onMsg)
    this.bus.statuses.delete(this.onStatus)
    this.bus.release()
    this.bus = null
  }

  connect(host, opts = {}) {
    this.disconnect()
    this.target = { key: host.key, hostId: host.hostId, name: host.name, screens: host.screens ?? [] }
    this.quality = opts.quality ?? defaultQuality()
    this.screen = opts.screen ?? null
    this.state = 'asking'
    this.sid = rid()
    this.bus.send(host.key, 'hello', { hostId: host.hostId, device: this.me.id, token: this.me.token, name: this.me.name })
    clearTimeout(this.askTimer)
    this.askTimer = setTimeout(() => { if (this.state === 'asking') { this.state = 'failed'; this.emit() } }, 10000)
    this.emit()
  }

  async onSignal(p) {
    if (!this.target || p.hostId !== this.target.hostId) return
    if (p.type === 'pending') { this.state = 'pending'; this.code = p.code; return this.emit() }
    if (p.type === 'denied' || p.type === 'busy') { this.teardown(); this.state = p.type; return this.emit() }
    if (p.type === 'bye') { this.teardown(); this.state = 'lost'; return this.emit() }
    if (p.type === 'ok') { this.target.key = p.from; if (p.screens?.length) this.target.screens = p.screens; return this.offer() }
    if (p.type === 'answer' && this.pc) {
      await this.pc.setRemoteDescription({ type: 'answer', sdp: p.sdp }).catch(() => {})
      for (const c of this.earlyIce ?? []) this.pc.addIceCandidate(c).catch(() => {})
      this.earlyIce = null
    }
    if (p.type === 'ice' && p.candidate) {
      if (this.pc?.remoteDescription) this.pc.addIceCandidate(p.candidate).catch(() => {})
      else (this.earlyIce ??= []).push(p.candidate)
    }
  }

  async offer() {
    clearTimeout(this.askTimer)
    this.state = 'connecting'
    this.code = null
    this.emit()
    const pc = new RTCPeerConnection({ iceServers: await loadIce() })
    this.pc = pc
    const vt = pc.addTransceiver('video', { direction: 'recvonly' })
    pc.addTransceiver('audio', { direction: 'recvonly' })
    // H264 primeiro so quando este aparelho decodifica por hardware (celular: VP8 por software a 1080p60 pesa e atrasa).
    if (await hardwareH264()) {
      const caps = RTCRtpReceiver.getCapabilities?.('video')?.codecs
      if (caps && vt.setCodecPreferences) {
        const rank = (c) => (c.mimeType === 'video/H264' ? 0 : 1)
        try { vt.setCodecPreferences([...caps].sort((a, b) => rank(a) - rank(b))) } catch { /* ordem padrao */ }
      }
    }
    this.ctl = pc.createDataChannel('ctl', { ordered: true })
    this.move = pc.createDataChannel('move', { ordered: false, maxRetransmits: 0 })
    const onMessage = (e) => this.onData(e.data)
    this.ctl.onmessage = onMessage
    this.move.onmessage = onMessage
    this.ctl.onopen = () => { this.beat = setInterval(() => this.sendCtl({ t: 'hb' }), 2000) }
    const stream = new MediaStream()
    pc.ontrack = (e) => {
      stream.addTrack(e.track)
      if ('playoutDelayHint' in e.receiver) e.receiver.playoutDelayHint = 0
      if ('jitterBufferTarget' in e.receiver) e.receiver.jitterBufferTarget = 0
      this.stream = stream
      this.emit()
    }
    pc.onicecandidate = (e) => e.candidate && this.bus?.send(this.target.key, 'ice', { hostId: this.target.hostId, candidate: e.candidate.toJSON() })
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return
      if (pc.connectionState === 'connected') { this.state = 'live'; this.emit() }
      if (pc.connectionState === 'failed') { this.teardown(); this.state = 'failed'; this.emit() }
    }
    await pc.setLocalDescription(await pc.createOffer())
    this.bus.send(this.target.key, 'offer', { hostId: this.target.hostId, sdp: pc.localDescription.sdp, quality: this.quality, screen: this.screen })
    clearInterval(this.statsTimer)
    this.lastBytes = null
    this.statsTimer = setInterval(() => this.poll(), 1000)
  }

  onData(raw) {
    let m
    try { m = JSON.parse(raw) } catch { return }
    if (m.t === 'cur') { this.cursor = { x: m.x, y: m.y, k: m.k ?? this.cursor?.k ?? 'arrow' }; for (const fn of this.cursorFns ?? []) fn(this.cursor) }
    else if (m.t === 'info') { this.info = m; this.quality = m.quality; this.emit() }
    else if (m.t === 'clip') { this.clip = { text: String(m.s ?? ''), at: Date.now() }; this.emit() }
  }

  onCursor(fn) { (this.cursorFns ??= new Set()).add(fn); return () => this.cursorFns.delete(fn) }

  async poll() {
    const pc = this.pc
    if (!pc) return
    const report = await pc.getStats().catch(() => null)
    if (!report) return
    let pair = null, video = null
    report.forEach((r) => {
      if (r.type === 'candidate-pair' && (r.nominated || r.selected) && r.state === 'succeeded') pair = r
      if (r.type === 'inbound-rtp' && r.kind === 'video') video = r
    })
    if (pair) {
      // Bytes da conexao inteira (video, audio, controle, cabecalhos RTP/SRTP), nos dois sentidos.
      const bytes = (pair.bytesReceived ?? 0) + (pair.bytesSent ?? 0)
      const now = performance.now()
      if (this.lastBytes) this.stats.mbps = (bytes - this.lastBytes.bytes) * 8 / ((now - this.lastBytes.at) / 1000) / 1e6
      this.lastBytes = { bytes, at: now }
      this.stats.bytes = bytes
      this.stats.rtt = pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null
    }
    if (video) { this.stats.fps = video.framesPerSecond ?? null; this.stats.width = video.frameWidth ?? null; this.stats.height = video.frameHeight ?? null }
    this.emit()
  }

  sendCtl(m) { if (this.ctl?.readyState === 'open') this.ctl.send(JSON.stringify(m)) }
  sendMove(m) {
    if (this.move?.readyState === 'open' && this.move.bufferedAmount < 16384) this.move.send(JSON.stringify(m))
    else this.sendCtl(m)
  }

  setQuality(id) { this.quality = quality(id).id; localStorage.setItem('visor.remoteQuality', this.quality); this.sendCtl({ t: 'quality', q: this.quality }) }
  setAudio(on) { this.sendCtl({ t: 'audio', on }) }
  setScreen(sourceId) { this.screen = sourceId; this.sendCtl({ t: 'screen', sourceId }) }

  teardown() {
    clearTimeout(this.askTimer)
    clearInterval(this.beat)
    clearInterval(this.statsTimer)
    this.pc?.close()
    this.pc = null
    this.ctl = this.move = null
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
    this.info = null
    this.cursor = null
    this.code = null
    this.earlyIce = null
  }

  disconnect() {
    if (this.target && this.state !== 'idle') {
      this.sendCtl({ t: 'release' })
      this.bus?.send(this.target.key, 'bye', { hostId: this.target.hostId })
    }
    this.teardown()
    this.target = null
    this.state = 'idle'
    this.stats = { bytes: 0, mbps: 0, rtt: null, fps: null, width: null, height: null }
    this.emit()
  }
}

// Dois canais ligados em memoria (pagina de teste): mesma interface do remoteBus.
export function createLocalBuses() {
  const make = (self) => ({
    self, status: 'SUBSCRIBED', handlers: new Set(), syncs: new Set(), statuses: new Set(), presence: null, peer: null,
    send(to, type, data = {}) {
      const payload = { from: self, to, type, ...JSON.parse(JSON.stringify(data)) }
      setTimeout(() => { if (to === this.peer.self || to === '*') for (const h of this.peer.handlers) h(payload) }, 15)
    },
    track(meta) { this.presence = meta; setTimeout(() => this.peer.sync(), 15) },
    untrack() { this.presence = null; setTimeout(() => this.peer.sync(), 15) },
    state() { return this.peer.presence ? { [this.peer.self]: [this.peer.presence] } : {} },
    sync() { const st = this.state(); for (const s of this.syncs) s(st) },
    release() {},
  })
  const a = make('host-lab'), b = make('ctl-lab')
  a.peer = b; b.peer = a
  return { host: a, client: b }
}

// KeyboardEvent.code -> tecla virtual do Windows (controle a partir de um computador ou teclado fisico).
const CODE_VK = {
  Backspace: 0x08, Tab: 0x09, Enter: 0x0D, NumpadEnter: 0x0D, ShiftLeft: 0xA0, ShiftRight: 0xA1, ControlLeft: 0xA2, ControlRight: 0xA3,
  AltLeft: 0xA4, AltRight: 0xA5, Pause: 0x13, CapsLock: 0x14, Escape: 0x1B, Space: 0x20, PageUp: 0x21, PageDown: 0x22, End: 0x23, Home: 0x24,
  ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28, PrintScreen: 0x2C, Insert: 0x2D, Delete: 0x2E,
  MetaLeft: 0x5B, MetaRight: 0x5C, ContextMenu: 0x5D,
  Numpad0: 0x60, Numpad1: 0x61, Numpad2: 0x62, Numpad3: 0x63, Numpad4: 0x64, Numpad5: 0x65, Numpad6: 0x66, Numpad7: 0x67, Numpad8: 0x68, Numpad9: 0x69,
  NumpadMultiply: 0x6A, NumpadAdd: 0x6B, NumpadComma: 0x6C, NumpadSubtract: 0x6D, NumpadDecimal: 0x6E, NumpadDivide: 0x6F,
  Semicolon: 0xBA, Equal: 0xBB, Comma: 0xBC, Minus: 0xBD, Period: 0xBE, Slash: 0xBF, Backquote: 0xC0, IntlRo: 0xC1,
  BracketLeft: 0xDB, Backslash: 0xDC, BracketRight: 0xDD, Quote: 0xDE, IntlBackslash: 0xE2,
  AudioVolumeMute: 0xAD, AudioVolumeDown: 0xAE, AudioVolumeUp: 0xAF, MediaTrackNext: 0xB0, MediaTrackPrevious: 0xB1, MediaStop: 0xB2, MediaPlayPause: 0xB3,
}
export function codeToVk(code) {
  if (CODE_VK[code]) return CODE_VK[code]
  let m = code.match(/^Key([A-Z])$/)
  if (m) return m[1].charCodeAt(0)
  m = code.match(/^Digit(\d)$/)
  if (m) return 0x30 + Number(m[1])
  m = code.match(/^F(\d{1,2})$/)
  if (m && +m[1] >= 1 && +m[1] <= 24) return 0x6F + Number(m[1])
  return 0
}

export const VK = {
  BACK: 0x08, TAB: 0x09, ENTER: 0x0D, SHIFT: 0xA0, CTRL: 0xA2, ALT: 0xA4, ESC: 0x1B, SPACE: 0x20, PGUP: 0x21, PGDN: 0x22, END: 0x23, HOME: 0x24,
  LEFT: 0x25, UP: 0x26, RIGHT: 0x27, DOWN: 0x28, DEL: 0x2E, WIN: 0x5B, F4: 0x73, F5: 0x74, F11: 0x7A,
  MUTE: 0xAD, VOLDOWN: 0xAE, VOLUP: 0xAF, NEXT: 0xB0, PREV: 0xB1, PLAY: 0xB3,
  A: 0x41, C: 0x43, D: 0x44, E: 0x45, L: 0x4C, R: 0x52, S: 0x53, T: 0x54, V: 0x56, X: 0x58, Z: 0x5A,
}
