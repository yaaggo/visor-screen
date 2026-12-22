// Controle remoto de ponta a ponta: RemoteHost e RemoteClient reais, WebRTC em loopback, sinalizacao em memoria.
(async () => {
  const [{ RemoteHost }, { RemoteClient }, { createLocalBuses }] = await Promise.all([
    import('/src/lib/remote/host.js'), import('/src/lib/remote/client.js'), import('/src/lib/remote/bus.js')])
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (what, test, ms = 12000) => {
    for (const end = performance.now() + ms; performance.now() < end; await wait(40)) if (await test()) return
    throw new Error('Tempo excedido: ' + what + ' (' + client.state + ')')
  }
  for (const key of ['visor.remoteTrusted', 'visor.remoteDevice', 'visor.remoteToken', 'visor.remoteHostId']) localStorage.removeItem(key)
  const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 })
  const g = canvas.getContext('2d')
  const ticker = setInterval(() => { g.fillStyle = `hsl(${performance.now() / 9} 60% 50%)`; g.fillRect(0, 0, 640, 360) }, 40)
  const inputs = []
  let captures = 0, sessions = 0, clip = ''
  const api = {
    hostname: async () => 'PC', session: async (o) => { if (o) sessions++; return true }, display: async () => true,
    // Listar telas demora no PC de verdade: e nessa janela que os candidatos ICE do celular chegam.
    displays: async () => { await wait(400); return ['a', 'b'].map((id, i) => ({ sourceId: id, displayId: id, name: id, primary: !i, width: 640, height: 360 })) },
    onCursor: () => () => {}, clipboard: async (text) => (typeof text === 'string' ? (clip = text, true) : clip), input: (m) => inputs.push(m),
  }
  const capture = async () => { captures++; return Object.assign(canvas.captureStream(25), { visorCursor: 'overlay' }) }
  const buses = createLocalBuses()
  const host = new RemoteHost({ uid: 'qa', bus: buses.host, api, capture, onChange() {} })
  const client = new RemoteClient({ uid: 'qa', bus: buses.client, onChange() {} })
  const added = { ok: 0, failed: 0 }, sent = { ice: 0 }
  const add = RTCPeerConnection.prototype.addIceCandidate
  RTCPeerConnection.prototype.addIceCandidate = function (c) {
    const mine = host.session?.pc === this
    return add.call(this, c).then((v) => { if (mine) added.ok++; return v }, (e) => { if (mine) added.failed++; throw e })
  }
  buses.host.handlers.add((p) => { if (p.type === 'ice') sent.ice++ })
  const frames = async () => {
    let n = 0
    ;(await client.pc?.getStats())?.forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'video') n = r.framesDecoded ?? 0 })
    return n
  }
  const playing = async (what) => { await until(what, () => client.state === 'live'); const n = await frames(); await until(what + ' (quadros)', async () => await frames() > n + 3) }
  const result = {}
  try {
    await host.start()
    client.start()
    await until('PC na lista', () => client.hosts.length === 1)

    // O primeiro pedido se perde; o cliente repete e o codigo aparece igual nos dois lados.
    buses.client.down = true
    client.connect(client.hosts[0], { quality: 'auto' })
    await wait(200)
    buses.client.down = false
    await until('codigo', () => client.state === 'pending')
    result.sameCode = client.code === host.pending.code
    host.approve()
    await playing('conectar')
    await wait(300)
    result.iceKept = sent.ice > 0 && added.ok === sent.ice && added.failed === 0

    // Posicao atrasada do canal sem ordem nao desfaz a mais nova; o clique leva a propria posicao.
    client.sendPos(.5, .5)
    await until('posicao', () => inputs.some((m) => m.x === .5))
    client.move.send(JSON.stringify({ t: 'pos', x: .1, y: .1, i: 0 }))
    client.sendClick(0, { x: .7, y: .7 })
    await until('clique', () => inputs.filter((m) => m.t === 'btn').length === 2)
    await wait(100)
    result.ordered = !inputs.some((m) => m.x === .1) && inputs.findIndex((m) => m.x === .7) < inputs.findIndex((m) => m.t === 'btn')
    const long = 'á😀'.repeat(6000)
    client.sendClip(long)
    await until('area de transferencia', () => clip === long)
    client.sendText('x'.repeat(1200))
    await until('texto longo', () => inputs.filter((m) => m.t === 'text').map((m) => m.s).join('').length === 1200)
    result.texts = inputs.filter((m) => m.t === 'text').every((m) => m.s.length <= 500)

    // Segundo plano: o PC para o video e volta sem reconectar.
    client.suspend()
    await until('pausa', () => host.session.videoSender.getParameters().encodings[0].active === false)
    client.resume()
    await playing('retomar')

    // Queda do lado do PC: reconecta sozinho aproveitando a mesma captura.
    const before = captures, bytes = client.stats.bytes
    host.session.pc.close()
    await until('perceber a queda', () => client.state === 'reconnecting')
    await playing('reconectar')
    result.captureReused = captures === before
    await wait(1200)
    result.bytesKept = client.stats.bytes > bytes

    // A fonte morre (monitor desligado) e reabre; trocar de tela funciona.
    const stream = host.session.stream
    stream.getVideoTracks()[0].dispatchEvent(new Event('ended'))
    await until('reabrir captura', () => host.session.stream !== stream)
    await playing('reabrir captura')
    client.setScreen('b')
    await until('trocar tela', () => client.info?.screen === 'b')
    await playing('trocar tela')

    host.end('bye', 'user')
    await until('encerrar no PC', () => client.state === 'lost')
    client.disconnect()
    result.released = !host.session && stream.getTracks().every((t) => t.readyState === 'ended')
    // Aparelho ja aprovado entra direto.
    client.connect(client.hosts[0], { quality: 'dados' })
    await playing('entrar de novo')
    result.sessions = sessions
    return result
  } finally {
    RTCPeerConnection.prototype.addIceCandidate = add
    client.stop(); host.stop()
    clearInterval(ticker)
  }
})()
