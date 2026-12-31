// Controle remoto de ponta a ponta: RemoteHost e RemoteClient reais, WebRTC em loopback, sinalizacao em memoria.
(async () => {
  const [{ RemoteHost }, { RemoteClient }, { createLocalBuses }, { createFakePc }, { bindGestures }] = await Promise.all([
    import('/src/lib/remote/host.js'), import('/src/lib/remote/client.js'), import('/src/lib/remote/bus.js'),
    import('/src/lib/remote/fakePc.js'), import('/src/lib/remote/gestures.js')])
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (what, test, ms = 12000) => {
    for (const end = performance.now() + ms; performance.now() < end; await wait(40)) if (await test()) return
    throw new Error('Tempo excedido: ' + what + ' (' + client.state + ')')
  }
  for (const key of ['visor.remoteTrusted', 'visor.remoteDevice', 'visor.remoteToken', 'visor.remoteHostId', 'visor.remoteAdmin']) localStorage.removeItem(key)
  const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 })
  const g = canvas.getContext('2d')
  const ticker = setInterval(() => { g.fillStyle = `hsl(${performance.now() / 9} 60% 50%)`; g.fillRect(0, 0, 640, 360) }, 40)
  const inputs = []
  let captures = 0, sessions = 0, clip = ''
  const pc = createFakePc()
  const api = {
    ...pc.api,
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

    // Arquivos: envio com a conexao caindo no meio continua de onde parou e chega igual.
    await until('canal de arquivos', () => client.canCall)
    const size = 12e6, movie = Uint8Array.from({ length: size }, (_, i) => (i * 17) ^ (i >> 9))
    let reads = 0
    pc.st.slow = 8
    const sending = client.transfers.upload([{ name: 'video.mp4', size, read: async (at, n) => { reads += n; return movie.slice(at, at + n) } }])
    await until('envio andando', () => client.transfers.items[0].at > 2e6)
    host.session.pc.close()
    await until('queda no envio', () => client.state === 'reconnecting')
    pc.st.slow = 0
    const [sentFile] = await sending
    const stored = pc.st.tree.get(sentFile.remote.path).data
    result.uploadResumed = reads < size * 1.7 && stored.length === size && stored.every((b, i) => b === movie[i])
    // Do PC para o celular, com o video parado e sem perguntar; pedido que falha volta com o motivo.
    await playing('voltar depois do envio')
    const saved = []
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () { saved.push(this.download) }
    client.setVideo(false)
    await until('video parado', () => host.session.videoSender.getParameters().encodings[0].active === false)
    pc.st.send([{ path: pc.home + '\\Videos\\clipe.mp4', name: 'clipe.mp4', size: 9_500_000 }])
    await until('arquivo do PC', () => saved.length === 1)
    HTMLAnchorElement.prototype.click = click
    const down = client.transfers.items.at(-1), got = new Uint8Array(await down.result.blob.arrayBuffer()), real = pc.st.tree.get(down.path).data
    result.downloadIntact = got.length === real.length && got.every((b, i) => b === real[i])
    client.setVideo(true)
    await playing('video de volta')
    result.callError = await client.rpc('list', { path: 'C:\\nada' }).catch((e) => e.message) === 'Não encontrado'
    result.bigAnswer = (await client.rpc('apps')).length > 50 && Object.keys(await client.rpc('shots')).length > 2
    // Copiou no PC: chega aqui; o aviso de janela de administrador tambem.
    pc.st.emit({ t: 'clip', text: 'copiado' })
    await until('area automatica', () => client.clip?.text === 'copiado')
    pc.st.emit({ t: 'state', state: 'admin' })
    await until('estado do Windows', () => client.pcState === 'admin')

    // Avisos de administrador: sem autorizacao nada abre; autorizado, comandos e imagem passam cifrados e so por la.
    result.adminOff = !client.adminOn && !client.admin
    pc.st.service.st.refuse = true
    result.adminRefused = await client.setupAdmin().catch((e) => e.message) === 'Recusado no PC' && !client.adminOn
    pc.st.service.st.refuse = false
    await client.setupAdmin()
    let picture = null
    const offSecure = client.onEvent((e) => { if (e.t === 'secure') { picture = [e.width, e.height, e.image.size]; e.drawn() } })
    pc.st.service.setSecure(true)
    pc.st.emit({ t: 'state', state: 'secure' })
    await until('tela protegida', () => client.secureView && picture)
    inputs.length = 0
    client.sendText('minha senha'); client.sendClick(0, { x: .5, y: .5 }); client.sendCtl({ t: 'combo', vks: [0x0D] })
    await until('comandos cifrados', () => pc.st.service.st.lines.includes('key 13 0'))
    result.adminTyped = pc.st.service.st.typed === 'minha senha' && inputs.length === 0 && picture[0] === 1280
    result.secretKept = !JSON.stringify(pc.st.log).includes('senha') && !client.clips.some((x) => x.text.includes('senha'))
    // O servico trocado por outro (chave diferente) nao recebe nada.
    client.closeAdmin()
    const pins = localStorage.getItem('visor.remoteAdmin')
    localStorage.setItem('visor.remoteAdmin', pins.replace(/:"04[0-9a-f]{8}/, ':"04deadbeef'))
    await client.openAdmin()
    result.adminPinned = !client.admin && client.adminNote === 'O PC mudou. Ative de novo'
    localStorage.setItem('visor.remoteAdmin', pins)
    pc.st.service.setSecure(false)
    pc.st.emit({ t: 'state', state: 'ok' })
    await until('voltar ao normal', () => client.pcState === 'ok' && !client.secureView)
    offSecure()

    // Gestos: tres dedos para o lado seguram o Alt e andam um Tab por passo; ao soltar, o Alt sai.
    const pad = Object.assign(document.createElement('div'), { style: 'position:fixed;inset:0' })
    document.body.append(pad)
    pad.setPointerCapture = () => {}
    const cur = { x: .5, y: .5, known: true }
    let taps = 0, chrome = 0
    const off = bindGestures(pad, client, { live: () => true, mode: () => 'pad', overlay: () => true, cursor: () => cur, predict: (x, y) => Object.assign(cur, { x, y }), screenPx: () => ({ w: 640, h: 360 }), toNorm: () => ({ x: .5, y: .5 }), zoom: () => ({ s: 1, x: 0, y: 0 }), setZoom() {} },
      { onTap: () => taps++, onChrome: () => chrome++, spent() {} })
    const touch = (type, id, x, y) => pad.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true }))
    const keys = () => inputs.filter((m) => m.t === 'key').map((m) => m.vk.toString(16) + (m.d ? '+' : '-')).join(' ')
    inputs.length = 0
    for (const id of [1, 2, 3]) touch('pointerdown', id, 100 + id * 40, 300)
    for (let step = 1; step <= 10; step++) for (const id of [1, 2, 3]) touch('pointermove', id, 100 + id * 40 + step * 20, 300)
    for (const id of [1, 2, 3]) touch('pointerup', id, 0, 0)
    await until('Alt solto', () => keys().endsWith('a4-'))
    result.appSwitch = /^a4\+ 9\+ 9-( 9\+ 9-){1,3} a4-$/.test(keys())
    for (const id of [1, 2, 3]) touch('pointerdown', id, 100 + id * 40, 300)
    for (const id of [1, 2, 3]) touch('pointerup', id, 100 + id * 40, 300)
    touch('pointerdown', 1, 50, 50); touch('pointerup', 1, 50, 50)
    result.taps = taps === 1 && chrome === 1
    off(); pad.remove()

    // A fonte morre (monitor desligado) e reabre; trocar de tela funciona.
    const stream = host.session.stream
    stream.getVideoTracks()[0].dispatchEvent(new Event('ended'))
    await until('reabrir captura', () => host.session.stream !== stream)
    await playing('reabrir captura')
    inputs.length = 0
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

    // App fechado no meio da sessao (processo morto, sem despedida): o PC solta sozinho em pouco tempo, e abrir o app de
    // novo entra na hora, com a lista clicavel. fora() = o que sobra quando o Android mata a pagina.
    const { mountRemotePage } = await import('/tests/browser/remotePage.jsx')
    const vanish = () => { const { pc } = client; client.suspend(); pc.onconnectionstatechange = null; client.ctl.onclose = null; client.pc = client.ctl = client.move = client.data = null; clearInterval(client.beat); clearInterval(client.statsTimer); client.state = 'idle'; return pc }
    const dead = vanish()
    await until('pausa', () => host.session.paused)
    dead.close()
    const { box, unmount } = mountRemotePage(buses.client)
    await until('lista', () => box.querySelector('.rc-host'))
    result.reopenable = host.session !== null && !box.querySelector('.rc-host').disabled && !box.querySelector('.rc-host-side').disabled
    box.querySelector('.rc-host').click()
    await until('entrar depois de fechar o app', () => window.__remote?.state === 'live')
    window.__remote.stop()
    unmount()
    await until('PC livre ao sair', () => !host.session)

    // Outro aparelho aprovado: com a sessao em uso, avisa e pode assumir; quem estava recebe o fim.
    client.connect(client.hosts[0], { quality: 'dados' })
    await playing('primeiro aparelho')
    const mine = client.me
    localStorage.setItem('visor.remoteTrusted', JSON.stringify([...JSON.parse(localStorage.getItem('visor.remoteTrusted')), { device: 'outro', name: 'Outro', hash: JSON.parse(localStorage.getItem('visor.remoteTrusted'))[0].hash }]))
    const other = new RemoteClient({ uid: 'qa', bus: buses.client, onChange() {} })
    other.me = { ...mine, id: 'outro' }
    other.start()
    other.connect(other.hosts[0], { quality: 'dados' })
    await until('em uso', () => other.state === 'busy')
    other.takeOver()
    await until('assumir', () => other.state === 'live')
    await until('avisar o primeiro', () => client.state === 'lost')
    // Sumiu de vez, pausado: o PC nao espera os 10 minutos de quem so trocou de app.
    await until('PC ver a conexao', () => host.session.connected)
    const gone = host.session
    Object.assign(gone, { paused: true, downAt: Date.now() - 60000, connected: false })
    // O outro aparelho segue vivo no teste e reconecta em seguida: o que vale e a sessao antiga ter saido.
    await until('soltar a sessao morta', () => host.session !== gone, 4000)
    other.stop()
    return result
  } finally {
    window.__remote?.stop?.()
    RTCPeerConnection.prototype.addIceCandidate = add
    client.stop(); host.stop()
    clearInterval(ticker)
  }
})()
