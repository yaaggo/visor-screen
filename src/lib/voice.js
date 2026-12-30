// Voz da call: microfone opcional, sempre comeca desligado. Malha de audio entre quem esta na sala (uma
// RTCPeerConnection por par, separada das conexoes de video), aberta so quando um dos dois liga o microfone.
// Sinalizacao no canal da sala (evento broadcast 'voice'); nada passa pela presenca, cujo limite e apertado.
//   'hi'    { mic, muted } para todos: entrei ou reabri o canal. Quem recebe responde 'state'.
//   'state' { mic, muted }: estado da voz. Quem responde entende voz (versoes antigas ficam fora da malha).
//   'need'  : o lado de id maior pede a conexao. Quem oferece e sempre o id menor (sem colisao de ofertas).
//   'offer' / 'answer' / 'ice' / 'bye' com sid.
// Cada conexao tem um transceiver de audio sendrecv: ligar, trocar ou silenciar o microfone e so replaceTrack
// (ou track.enabled), sem renegociar. A reproducao e por <audio> (o cancelamento de eco do navegador cobre),
// com volume e mudo por pessoa guardados pelo perfil, e "nao ouvir vozes" (so a transmissao) para o proprio cliente.

import { watchRelay } from './turn.js'

const uid = () => Math.random().toString(36).slice(2, 10)
const GONE_MS = 15000
const CONNECT_MS = 20000
const SPEAK_RMS = 0.018
const SPEAK_HOLD_MS = 320

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v) } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* sem armazenamento */ } },
}
export const MIC_DEVICE_KEY = 'visor.micDevice'
const MIC_CONSTRAINTS = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }

export class VoiceMesh {
  constructor({ me, send, loadIce, onChange, relayAllowed = () => true, profileOf = () => null }) {
    this.me = me
    this.send = send // (to, type, data) => void; to = endpoint ou '*'
    this.loadIce = loadIce
    this.relayAllowed = relayAllowed
    this.onChange = onChange
    this.profileOf = profileOf
    this.links = new Map() // peer -> { pc, sid, pending, stream, audio, timer }
    this.states = new Map() // peer -> { mic, muted }
    this.present = new Set()
    this.gone = new Map()
    this.asked = new Map() // peer -> ultimo 'need' (ms)
    this.meters = new Map() // id -> { src, an, buf, level, hold }
    this.speaking = new Set()
    this.mic = null // { stream, track }
    this.muted = false
    this.deaf = false
    this.starting = false
    this.error = null
    this.deviceId = store.get(MIC_DEVICE_KEY, null)
    this.volumes = store.get('visor.voiceVolume', {}) // perfil -> 0..1
    this.silenced = new Set(store.get('visor.voiceSilenced', [])) // perfis que voce silenciou
    this.closed = false
    // Autoplay bloqueado (sem gesto ainda): o proximo toque libera os <audio> e o contexto dos medidores.
    this.unblock = () => {
      for (const l of this.links.values()) if (l.audio?.paused && l.stream) l.audio.play().catch(() => {})
      if (this.ctx?.state === 'suspended') this.ctx.resume().catch(() => {})
    }
    addEventListener('pointerdown', this.unblock, true)
    addEventListener('keydown', this.unblock, true)
  }

  emit() { if (!this.closed) this.onChange?.() }

  key(id) { return this.profileOf(id) ?? id }
  volumeOf(id) { return this.volumes[this.key(id)] ?? 1 }
  isSilenced(id) { return this.silenced.has(this.key(id)) }
  stateData() { return { mic: !!this.mic, muted: this.muted } }

  snapshot() {
    return {
      mic: !!this.mic,
      muted: this.muted,
      deaf: this.deaf,
      starting: this.starting,
      error: this.error,
      deviceId: this.deviceId,
      peers: [...this.states].filter(([id]) => this.present.has(id)).map(([id, s]) => ({
        id, mic: !!s.mic, muted: !!s.muted, volume: this.volumeOf(id), silenced: this.isSilenced(id),
        connected: this.links.get(id)?.pc.connectionState === 'connected',
      })),
    }
  }

  // Canal (re)aberto: anuncia o proprio estado e descobre quem entende voz.
  hello() { this.send('*', 'hi', this.stateData()) }
  broadcast() { this.send('*', 'state', this.stateData()) }

  onPresence(ids) {
    this.present = ids
    for (const id of this.links.keys()) {
      if (ids.has(id)) { clearTimeout(this.gone.get(id)); this.gone.delete(id) }
      else if (!this.gone.has(id)) this.gone.set(id, setTimeout(() => {
        this.gone.delete(id)
        if (!this.present.has(id)) { this.drop(id); this.emit() }
      }, GONE_MS))
    }
    this.emit()
  }

  async onSignal({ from, type, sid, sdp, candidate, mic, muted }) {
    if (this.closed || !from || from === this.me) return
    try {
      if (type === 'hi' || type === 'state') {
        const prev = this.states.get(from)
        this.states.set(from, { mic: !!mic, muted: !!muted })
        if (type === 'hi') this.send(from, 'state', this.stateData())
        if (mic || this.mic) this.connect(from)
        if (!prev || prev.mic !== !!mic || prev.muted !== !!muted) this.emit()
        return
      }
      if (type === 'need') {
        // So pede quem nao tem conexao: a que restou aqui morreu do outro lado (menos uma oferta que acabou de sair).
        const stale = this.links.get(from)
        if (stale && Date.now() - stale.at < 3000) return
        this.drop(from)
        return this.connect(from)
      }
      if (type === 'offer') return await this.accept(from, sid, sdp)
      const link = this.links.get(from)
      if (link?.sid !== sid) return
      if (type === 'answer' && link.pc.signalingState === 'have-local-offer') {
        await link.pc.setRemoteDescription(sdp)
        await this.flush(link)
      } else if (type === 'ice') {
        if (link.pc.remoteDescription) await link.pc.addIceCandidate(candidate).catch(() => {})
        else link.pending.push(candidate)
      } else if (type === 'bye') {
        this.drop(from)
        this.emit()
      }
    } catch (err) {
      console.warn('[voice]', type, err)
    }
  }

  connect(peer) {
    if (this.closed || peer === this.me || this.links.has(peer)) return
    if (this.me < peer) return void this.offer(peer).catch((err) => { console.warn('[voice] offer', err); this.drop(peer); this.retry(peer) })
    const now = Date.now()
    if (now - (this.asked.get(peer) ?? 0) < 4000) return
    this.asked.set(peer, now)
    this.send(peer, 'need')
  }

  open(peer, sid) {
    const pc = watchRelay(new RTCPeerConnection(), {
      allowed: this.relayAllowed,
      cut: () => { if (this.links.get(peer) === link) { this.drop(peer); this.retry(peer); this.emit() } },
    })
    const link = { pc, sid, pending: [], stream: null, audio: null, timer: 0, at: Date.now() }
    this.links.set(peer, link)
    pc.onicecandidate = (e) => e.candidate && this.send(peer, 'ice', { sid, candidate: e.candidate.toJSON() })
    pc.ontrack = (e) => {
      link.stream = new MediaStream([e.track])
      this.play(peer, link)
      this.emit()
    }
    pc.onconnectionstatechange = () => {
      if (this.links.get(peer) !== link) return
      if (pc.connectionState === 'connected') clearTimeout(link.timer)
      if (pc.connectionState === 'failed') { this.drop(peer); this.retry(peer) }
      this.emit()
    }
    // Sem conectar em 20 s: desiste e tenta de novo enquanto alguem da dupla estiver com o microfone ligado.
    link.timer = setTimeout(() => {
      if (this.links.get(peer) !== link || pc.connectionState === 'connected') return
      this.drop(peer)
      this.retry(peer)
      this.emit()
    }, CONNECT_MS)
    return link
  }

  async ice(link) {
    const iceServers = await this.loadIce()
    if (link.pc.signalingState !== 'closed') link.pc.setConfiguration({ iceServers })
  }

  async flush(link) {
    for (const c of link.pending.splice(0)) await link.pc.addIceCandidate(c).catch(() => {})
  }

  async offer(peer) {
    const link = this.open(peer, uid())
    link.pc.addTransceiver(this.mic?.track ?? 'audio', { direction: 'sendrecv' })
    await this.ice(link)
    if (this.links.get(peer) !== link) return
    await link.pc.setLocalDescription(await link.pc.createOffer())
    if (this.links.get(peer) === link) this.send(peer, 'offer', { sid: link.sid, sdp: link.pc.localDescription.toJSON() })
  }

  async accept(peer, sid, sdp) {
    if (this.links.get(peer)?.sid === sid) return
    this.drop(peer)
    const link = this.open(peer, sid)
    await this.ice(link)
    if (this.links.get(peer) !== link) return
    await link.pc.setRemoteDescription(sdp)
    const [t] = link.pc.getTransceivers()
    if (t) {
      t.direction = 'sendrecv'
      await t.sender.replaceTrack(this.mic?.track ?? null)
    }
    await this.flush(link)
    await link.pc.setLocalDescription(await link.pc.createAnswer())
    if (this.links.get(peer) === link) this.send(peer, 'answer', { sid, sdp: link.pc.localDescription.toJSON() })
  }

  retry(peer) {
    setTimeout(() => {
      if (this.closed || !this.present.has(peer)) return
      if (!this.mic && !this.states.get(peer)?.mic) return
      this.connect(peer)
      // O pedido ('need') pode se perder com o canal reabrindo: confere de novo ate haver conexao.
      if (!this.links.has(peer)) this.retry(peer)
    }, 4500)
  }

  drop(peer) {
    const link = this.links.get(peer)
    if (!link) return
    this.links.delete(peer)
    clearTimeout(link.timer)
    link.pc.onconnectionstatechange = link.pc.ontrack = link.pc.onicecandidate = null
    link.pc.close()
    if (link.audio) { link.audio.pause(); link.audio.srcObject = null }
    this.unmeter(peer)
  }

  // ---------- reproducao ----------

  play(peer, link) {
    link.audio ??= new Audio()
    link.audio.autoplay = true
    link.audio.srcObject = link.stream
    this.applyOut(peer)
    link.audio.play().catch(() => {})
    this.meter(peer, link.stream)
  }

  applyOut(peer) {
    const l = this.links.get(peer)
    if (!l?.audio) return
    l.audio.volume = Math.max(0, Math.min(1, this.volumeOf(peer)))
    l.audio.muted = this.deaf || this.isSilenced(peer)
  }

  setDeaf(on) {
    this.deaf = !!on
    for (const id of this.links.keys()) this.applyOut(id)
    this.emit()
  }

  setVolume(peer, v) {
    this.volumes = { ...this.volumes, [this.key(peer)]: Math.max(0, Math.min(1, v)) }
    store.set('visor.voiceVolume', this.volumes)
    this.applyOut(peer)
    this.emit()
  }

  setSilenced(peer, on) {
    const k = this.key(peer)
    if (on) this.silenced.add(k)
    else this.silenced.delete(k)
    store.set('visor.voiceSilenced', [...this.silenced])
    this.applyOut(peer)
    this.emit()
  }

  // ---------- microfone ----------

  async enableMic(deviceId = this.deviceId) {
    if (this.starting || this.closed) return false
    this.starting = true
    this.error = null
    this.emit()
    try {
      let stream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...MIC_CONSTRAINTS, deviceId: { exact: deviceId } } : MIC_CONSTRAINTS })
      } catch (err) {
        if (!deviceId || err?.name === 'NotAllowedError') throw err
        stream = await navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS }) // o escolhido sumiu: usa o padrao
      }
      if (this.closed) { stream.getTracks().forEach((t) => t.stop()); return false }
      const [track] = stream.getAudioTracks()
      const old = this.mic
      if (!old) this.muted = false
      track.enabled = !this.muted
      track.addEventListener('ended', () => { if (this.mic?.track === track) this.disableMic() }, { once: true })
      this.mic = { stream, track }
      await this.pushTrack()
      old?.stream.getTracks().forEach((t) => t.stop())
      this.meter(this.me, stream)
      this.broadcast()
      for (const id of this.states.keys()) if (this.present.has(id)) this.connect(id)
      return true
    } catch (err) {
      this.error = err?.name === 'NotAllowedError' || err?.name === 'SecurityError' ? 'denied' : 'failed'
      return false
    } finally {
      this.starting = false
      this.emit()
    }
  }

  disableMic() {
    if (!this.mic) return
    const { stream } = this.mic
    this.mic = null
    this.muted = false
    void this.pushTrack()
    stream.getTracks().forEach((t) => t.stop())
    this.unmeter(this.me)
    this.broadcast()
    this.emit()
  }

  setMuted(on) {
    if (!this.mic) return
    this.muted = !!on
    this.mic.track.enabled = !this.muted
    this.broadcast()
    this.emit()
  }

  setDevice(id) {
    this.deviceId = id || null
    store.set(MIC_DEVICE_KEY, this.deviceId)
    if (this.mic) return this.enableMic(this.deviceId)
    this.emit()
  }

  async pushTrack() {
    const track = this.mic?.track ?? null
    for (const l of this.links.values()) {
      const sender = l.pc.getTransceivers()[0]?.sender
      if (sender && sender.track !== track) await sender.replaceTrack(track).catch(() => {})
    }
  }

  // ---------- quem esta falando ----------
  // Nivel RMS a 10 Hz. Quem fala ganha .is-speaking em todo elemento com data-voice="<endpoint>" (avatar da
  // plateia, carta da mao, nome no palco, botao do microfone): direto no DOM, sem re-render da sala a cada fala.

  level() { return this.meters.get(this.me)?.level ?? 0 }

  meter(id, stream) {
    if (typeof AudioContext === 'undefined') return
    try {
      if (!this.ctx) {
        this.ctx = new AudioContext()
        this.sink = this.ctx.createGain()
        this.sink.gain.value = 0
        this.sink.connect(this.ctx.destination)
      }
      this.unmeter(id)
      const src = this.ctx.createMediaStreamSource(stream)
      const an = this.ctx.createAnalyser()
      an.fftSize = 512
      src.connect(an).connect(this.sink)
      this.meters.set(id, { src, an, buf: new Float32Array(an.fftSize), level: 0, hold: 0 })
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {})
      this.loop ??= setInterval(() => this.tick(), 100)
    } catch { /* sem medidor: a voz funciona do mesmo jeito */ }
  }

  unmeter(id) {
    const m = this.meters.get(id)
    if (!m) return
    m.src.disconnect()
    m.an.disconnect()
    this.meters.delete(id)
    this.speaking.delete(id)
    if (!this.meters.size) {
      clearInterval(this.loop)
      this.loop = null
    }
    this.paint()
  }

  tick() {
    const now = performance.now()
    let changed = false
    for (const [id, m] of this.meters) {
      m.an.getFloatTimeDomainData(m.buf)
      let sum = 0
      for (const v of m.buf) sum += v * v
      m.level = Math.sqrt(sum / m.buf.length)
      const silent = id === this.me ? this.muted || !this.mic : !!this.states.get(id)?.muted
      if (!silent && m.level > SPEAK_RMS) m.hold = now + SPEAK_HOLD_MS
      const on = m.hold > now
      if (on !== this.speaking.has(id)) {
        if (on) this.speaking.add(id)
        else this.speaking.delete(id)
        changed = true
      }
    }
    // Elementos novos (carta recem-montada) tambem recebem a classe: pinta mesmo sem mudanca, e barato.
    this.paint()
  }

  paint() {
    if (typeof document === 'undefined') return
    for (const el of document.querySelectorAll('[data-voice]')) el.classList.toggle('is-speaking', this.speaking.has(el.dataset.voice))
  }

  close() {
    if (this.closed) return
    for (const [peer, link] of this.links) this.send(peer, 'bye', { sid: link.sid })
    for (const peer of [...this.links.keys()]) this.drop(peer)
    for (const t of this.gone.values()) clearTimeout(t)
    this.mic?.stream.getTracks().forEach((t) => t.stop())
    this.mic = null
    this.closed = true
    this.speaking.clear()
    this.paint()
    clearInterval(this.loop)
    this.ctx?.close().catch(() => {})
    removeEventListener('pointerdown', this.unblock, true)
    removeEventListener('keydown', this.unblock, true)
  }
}
