// Quem controla (celular, navegador, outro PC). Ver docs/controle-remoto.md.
//
// Estados: idle | asking | pending | connecting | live | reconnecting | denied | busy | lost | failed
// Depois de 'live', uma queda (troca Wi-Fi/4G, tela bloqueada, PC sem resposta) vira 'reconnecting': a ultima imagem
// fica na tela e um novo pedido com outro sid e feito ate voltar; o PC reaproveita a captura aberta.
import { createIceLoader } from '../ice.js'
import { API_BASE } from '../env.js'
import { hostsIn, remoteBus } from './bus.js'
import { defaultQuality, deviceIdentity, quality, rememberHost, rid } from './shared.js'
import { jsonReader, sendJson } from './transfer.js'
import { Transfers } from './transfers.js'
import { AdminLink, codeOf, deviceIdentity as adminIdentity, linesFor, pinOf, publicOf, setPin, toHex } from './admin.js'

const loadIce = createIceLoader(`${API_BASE}/api/turn`)
const HELLO_EVERY_MS = 2500
const HELLO_TRIES = 4
const CONNECT_MS = 20000
const DROP_MS = 3000            // 'disconnected' pode se recuperar sozinho; depois disso reconecta
const RETRY_MS = [0, 800, 1500, 3000, 5000]
const GIVE_UP_MS = 90000        // com a pagina visivel
const TEXT_CHUNK = 400          // o PC aceita ate 500 caracteres por mensagem de texto
const MAX_CLIP = 60_000        // uma mensagem do DataChannel leva ate 256 KB
const CALL_MS = 20000
const ADMIN_CALL_MS = 180000    // alguem precisa aprovar na tela do PC
const ADMIN_IDLE_MS = 20000     // o canal com o servico fecha depois de a tela protegida sair
const MAX_CLIPS = 20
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
    this.calls = new Map() // pedidos ao PC esperando resposta
    this.nextCall = 0
    this.eventFns = new Set()
    this.transfers = new Transfers(this)
    this.reset()
  }

  reset() {
    this.target = null
    this.code = null
    this.stream = null
    this.info = null
    this.clip = null
    this.clips = [] // textos copiados nesta sessao, dos dois lados (o mais novo primeiro)
    this.pcState = 'ok' // ok | admin | secure: nos dois ultimos o Windows ignora mouse e teclado
    this.edit = null    // campo de texto em foco no PC: { x, y, h }
    this.privacy = false
    this.videoHidden = false
    this.admin = null
    this.secureView = false
    this.adminNote = null // por que nao abriu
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
      stream: this.stream, info: this.info, stats: { ...this.stats }, clip: this.clip, clips: this.clips,
      pcState: this.pcState, privacy: this.privacy, caps: this.caps,
      adminOn: this.adminOn, adminNote: this.adminNote, secureView: !!this.secureView,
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
    // Pagina ou app fechando: sem isto o PC guardaria a sessao, achando que so mudou de app.
    this.onLeave = (e) => { if (!e.persisted && this.ctl) { this.sendPlain({ t: 'bye' }); this.send('bye', { sid: this.sid }) } }
    this.onNetwork = () => {
      this.bus?.wake()
      if (this.pc && this.state === 'live' && this.pc.connectionState !== 'connected') this.drop()
      else if (this.state === 'reconnecting') this.retry(0)
    }
    document.addEventListener('visibilitychange', this.onVisible)
    addEventListener('online', this.onNetwork)
    addEventListener('pagehide', this.onLeave)
    navigator.connection?.addEventListener?.('change', this.onNetwork)
    this.onSync(this.bus.state())
  }

  stop() {
    this.disconnect()
    this.closed = true
    if (!this.bus) return
    document.removeEventListener('visibilitychange', this.onVisible)
    removeEventListener('online', this.onNetwork)
    removeEventListener('pagehide', this.onLeave)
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
    this.videoHidden = !!opts.filesOnly
    this.take = !!opts.take
    this.lastTry = { host, opts }
    this.ask()
  }

  // Outro aparelho esta usando o PC: entra no lugar dele.
  takeOver() { const { host, opts } = this.lastTry; this.connect(host, { ...opts, take: true }) }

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
      this.bus?.send('*', 'hello', { hostId: this.target.hostId, sid, device: this.me.id, token: this.me.token, name: this.me.name, ...(this.take && { take: true }) })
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
    this.transfers.cancelAll()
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
    // Pagina escondida: espera voltar (resume), sem gastar bateria nem o prazo. Com arquivos no meio, continua tentando.
    if (document.visibilityState === 'hidden' && !this.transfers.active) return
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
    // Pedidos ao PC e arquivos: canal proprio, para uma lista grande nao segurar os cliques.
    this.data = pc.createDataChannel('data', { ordered: true, priority: 'low' })
    this.data.binaryType = 'arraybuffer'
    const read = jsonReader((m) => this.onDesk(m))
    this.data.onmessage = (e) => (typeof e.data === 'string' ? read(e.data) : this.transfers.onFrame(e.data))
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
        this.resuming = this.take = false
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
      if (m.state) this.onPcState(m.state)
      this.privacy = !!m.privacy
      if (m.caps) rememberHost({ hostId: this.target?.hostId, name: m.name, macs: m.macs })
      // Conexao nova: o PC volta a saber o que este aparelho quer receber.
      if (this.greeted !== this.ctl) {
        this.greeted = this.ctl
        this.sendCtl({ t: 'sync', on: localStorage.getItem('visor.remoteSync') !== '0' })
        this.sendCtl({ t: 'edit', on: localStorage.getItem('visor.remoteAutoKeys') !== '0' })
        if (this.videoHidden) this.sendCtl({ t: 'video', on: false })
        if (document.visibilityState === 'hidden') this.sendCtl({ t: 'pause', on: true })
      }
      if (this.canCall && this.called !== this.data) {
        this.called = this.data
        this.transfers.resume()
        this.fire({ t: 'ready' })
        if (this.pcState !== 'ok') void this.openAdmin()
      }
      // O PC reiniciou no meio da sessao: o som volta como estava.
      if (this.audioOn && !m.audio && !this.audioAsked) { this.audioAsked = true; this.sendCtl({ t: 'audio', on: true }) }
      this.emit()
    } else if (m.t === 'clip') {
      const text = String(m.s ?? '')
      this.clip = { text, at: Date.now() }
      this.remember(text, 'pc')
      this.fire({ t: 'clip', text, auto: !!m.auto })
      this.emit()
    } else if (m.t === 'state') { this.onPcState(m.state); this.emit() }
    else if (m.t === 'edit') { this.edit = m.on ? { x: m.x, y: m.y, h: m.h } : null; this.fire(m) }
    else if (m.t === 'copied') this.fire(m)
  }

  // Avisos para a interface: ready, clip, copied (arquivos ou imagem copiados no PC), edit, push.
  onEvent(fn) { this.eventFns.add(fn); return () => this.eventFns.delete(fn) }
  fire(event) { for (const fn of this.eventFns) fn(event) }

  remember(text, from) {
    if (!text.trim()) return
    this.clips = [{ text, from, at: Date.now() }, ...this.clips.filter((c) => c.text !== text)].slice(0, MAX_CLIPS)
  }

  // ---------- avisos de administrador e tela de bloqueio (admin.js) ----------

  // Este aparelho ja foi autorizado neste PC.
  get adminOn() { return !!this.target && !!pinOf(this.target.hostId) }

  // O que estava apertado por um caminho nao seria solto pelo outro.
  onPcState(state) {
    if (state === this.pcState) return
    this.sendCtl({ t: 'release' })
    this.pcState = state
    clearTimeout(this.adminTimer)
    if (state !== 'ok') void this.openAdmin()
    else this.adminTimer = setTimeout(() => this.closeAdmin(), ADMIN_IDLE_MS)
  }

  async openAdmin() {
    if (this.admin || this.adminOpening || !this.adminOn || !this.canCall || !this.caps.includes('admin')) return
    this.adminOpening = true
    const identity = await adminIdentity().catch(() => null)
    this.adminOpening = false
    if (this.admin || !identity || !this.canCall) return
    const link = this.admin = new AdminLink({
      identity, pin: pinOf(this.target.hostId),
      exchange: (hello) => this.rpc('adminopen', { hello: [...hello] }),
      send: (data) => this.sendPlain({ t: 'adm', d: btoa(String.fromCharCode(...data)) }),
      onMessage: (kind, data) => { if (this.admin === link) this.onAdmin(kind, data) },
      onEnd: () => { if (this.admin === link) { this.closeAdmin(); this.emit() } },
    })
    try {
      await link.open()
      if (this.admin !== link) return
      const s = this.info?.screens?.find((x) => x.sourceId === this.info.screen)
      if (s?.width) link.command(`rect ${s.x ?? 0} ${s.y ?? 0} ${s.width} ${s.height}`)
      link.command('view 1')
      this.adminNote = null
    } catch (error) {
      if (this.admin === link) this.closeAdmin()
      if (!error.lost) this.adminNote = error.message
    }
    this.emit()
  }
  closeAdmin() {
    clearTimeout(this.adminTimer)
    const link = this.admin
    this.admin = null
    this.secureView = false
    if (!link) return
    link.live = false
    this.sendPlain({ t: 'adm', d: '' }) // o servico encerra o agente
  }
  onAdminData(bytes) { this.admin?.receive(bytes.length ? bytes : null) }
  onAdmin(kind, data) {
    if (kind === 2) {
      const secure = new TextDecoder().decode(data) === 'secure'
      if (!secure && this.secureView) { this.secureView = false; this.emit() }
      return
    }
    if (kind !== 1) return
    const view = new DataView(data.buffer, data.byteOffset), link = this.admin
    // A proxima imagem so vem depois desta desenhada: em rede ruim, menos quadros em vez de atraso.
    const drawn = () => { if (this.admin === link) link.command('next') }
    if (!this.secureView) { this.secureView = true; this.emit() }
    this.fire({ t: 'secure', width: view.getUint16(0, true), height: view.getUint16(2, true), image: new Blob([data.subarray(4)], { type: 'image/jpeg' }), drawn })
  }
  // Mouse e teclado vao pelo canal cifrado enquanto o Windows ignora o caminho normal.
  viaAdmin(m) {
    if (this.pcState === 'ok' || !this.admin?.live) return false
    const lines = linesFor(m)
    if (!lines) return false
    for (const line of lines) this.admin.command(line)
    return true
  }

  // Pede a autorizacao; quem esta no PC confere o codigo e aprova.
  async adminCode() { return codeOf(await publicOf(await adminIdentity())) }
  async setupAdmin() {
    const { hostId } = this.target
    const identity = await adminIdentity(), key = toHex(await publicOf(identity))
    await this.rpc('adminsetup', { key })
    // Primeira conversa com o servico recem-instalado: guarda a chave dele. So vale se ele provar que a tem.
    this.closeAdmin()
    const link = new AdminLink({ identity, exchange: (hello) => this.rpc('adminopen', { hello: [...hello] }), send: (d) => this.sendPlain({ t: 'adm', d: btoa(String.fromCharCode(...d)) }), onMessage: () => link.proved?.() })
    this.admin = link
    try {
      await link.open()
      await new Promise((resolve, reject) => { link.proved = resolve; link.onEnd = () => reject(new Error('Não deu certo')); link.command('view 0'); setTimeout(() => reject(new Error('O PC não respondeu')), 10000) })
      setPin(hostId, link.service)
    } finally { this.closeAdmin() }
    this.adminNote = null
    if (this.pcState !== 'ok') void this.openAdmin()
    this.emit()
  }
  forgetAdmin() { setPin(this.target?.hostId, null); this.closeAdmin(); this.emit() }

  // ---------- pedidos ao PC ----------

  get caps() { return this.info?.caps ?? [] }
  get canCall() { return this.data?.readyState === 'open' && this.caps.includes('desk') }
  get videoOn() { return !this.videoHidden && document.visibilityState === 'visible' }
  sendData(m) { return sendJson(this.data, m) }

  rpc(name, args) {
    const lost = () => Object.assign(new Error('Sem conexão'), { lost: true })
    if (!this.canCall) return Promise.reject(lost())
    const id = ++this.nextCall
    return new Promise((resolve, reject) => {
      // Compactar e listar programas pela primeira vez demoram.
      const timer = setTimeout(() => { this.calls.delete(id); reject(new Error('O PC não respondeu')) }, name === 'zip' ? 600000 : name === 'adminsetup' ? ADMIN_CALL_MS : CALL_MS)
      this.calls.set(id, { resolve, reject, timer, lost })
      if (!this.sendData({ t: 'rpc', id, m: name, a: args })) { clearTimeout(timer); this.calls.delete(id); reject(lost()) }
    })
  }

  onDesk(m) {
    if (m.t === 'res') {
      const call = this.calls.get(m.id)
      if (!call) return
      this.calls.delete(m.id)
      clearTimeout(call.timer)
      return m.e ? call.reject(new Error(m.e)) : call.resolve(m.v)
    }
    if (m.t === 'ack') return this.transfers.onAck(m.id, m.at)
    if (m.t === 'fail') return this.transfers.onFail(m.id, m.e)
    // Arquivos mandados pelo PC: chegam sem perguntar, e o proprio dono da conta que mandou.
    if (m.t === 'push' && m.files?.length) { this.transfers.download(m.files); this.fire(m) }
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

  sendCtl(m) { if (!this.viaAdmin(m)) this.sendPlain(m) }
  sendPlain(m) { if (this.ctl?.readyState === 'open') this.ctl.send(JSON.stringify(m)) }
  // Posicoes: o canal rapido perde e embaralha pacotes, entao vao numeradas; cheio, descarta (a proxima substitui).
  sendMove(m) {
    if (this.viaAdmin(m)) return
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

  sendClip(text) {
    this.remember(text, 'me')
    this.sendCtl({ t: 'clip', s: text.slice(0, MAX_CLIP) })
    this.emit()
  }

  setPrivacy(on) { this.privacy = on; this.sendCtl({ t: 'privacy', on }); this.emit() }
  // Painel por cima da tela inteira: sem video, a banda fica para os arquivos.
  setVideo(on) {
    if (this.videoHidden === !on) return
    this.videoHidden = !on
    this.sendCtl({ t: 'video', on })
  }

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
    this.closeAdmin()
    const { pc } = this
    this.pc = this.ctl = this.move = this.data = this.greeted = this.called = null
    this.edit = null
    for (const call of this.calls.values()) { clearTimeout(call.timer); call.reject(call.lost()) }
    this.calls.clear()
    this.transfers.pause()
    pc?.close()
  }

  disconnect() {
    this.transfers.cancelAll()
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
