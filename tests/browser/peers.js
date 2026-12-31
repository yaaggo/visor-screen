(async () => {
  const { ScreenRoom } = await import('/src/lib/screen.js')
  const rooms = new Map()
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const actualFetch = window.fetch
  let recovered = false, calls = 0
  window.fetch = (url, options) => {
    if (!String(url).startsWith('/api/turn?room=qa')) return actualFetch(url, options)
    calls++
    return Promise.resolve(recovered
      ? Response.json({ iceServers: [{ urls: 'turn:127.0.0.1:9', username: 'qa', credential: 'qa' }], ttl: 100 })
      : new Response(null, { status: 503 }))
  }
  const canvas = document.createElement('canvas')
  canvas.width = 320
  canvas.height = 180
  const ctx = canvas.getContext('2d')
  const ticker = setInterval(() => {
    ctx.fillStyle = 'hsl(' + performance.now() / 8 + ' 50% 50%)'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }, 40)
  async function decoded(room) {
    const report = await room.inPc?.getStats()
    // A camera e uma segunda trilha de video (vazia aqui): conta a trilha com mais quadros, a da tela.
    return Math.max(0, ...[...(report?.values() ?? [])].filter(row => row.type === 'inbound-rtp' && row.kind === 'video').map(row => row.framesDecoded ?? 0))
  }
  async function playing(room) {
    for (let i = 0; i < 60; i++) {
      const frames = await decoded(room)
      if (frames > 3) return frames
      await wait(100)
    }
    throw new Error('Sem quadros de ' + room.me.id)
  }
  try {
    for (const id of ['sender', 'a', 'b']) {
      const room = new ScreenRoom({ supabase: { removeChannel() {} }, roomId: 'qa', me: { id, name:id === 'sender' ? 'yago' : id }, onChange() {} })
      room.channel = { state: 'joined', send({ payload }) { setTimeout(() => rooms.get(payload.to)?.onSignal(payload), 0) } }
      rooms.set(id, room)
    }
    const [sender, a, b] = rooms.values()
    const viaTurn = pc => pc.getConfiguration().iceServers.some(server => [server.urls].flat().includes('turn:127.0.0.1:9'))
    await sender.startShare({ stream:canvas.captureStream(25) }, '480p30', 2000000)
    for (const viewer of [a, b]) viewer.peers = [{ id:'sender', name:viewer === b ? 'yago' : 'outra', sharing:true, shareId:sender.shareId }]
    a.watch('sender')
    const before = await playing(a)
    const first = sender.out.get('a')
    const initial = first.getConfiguration().iceServers
    recovered = true
    await wait(5100)
    b.watch('sender')
    const second = await playing(b)
    // Quem ve o dono na call usa o retransmissor; sem ele, a sala descarta o que o servidor mandar.
    const ownerOnly = viaTurn(b.inPc) && !(await a.loadIce()).some(server => [server.urls].flat().some(u => u.startsWith('turn')))
    const config = sender.out.get('b').getConfiguration().iceServers
    const firstPreserved = first === sender.out.get('a') && JSON.stringify(initial) === JSON.stringify(first.getConfiguration().iceServers)
    const firstAdvanced = await decoded(a) > before
    a.stopWatching('sender')
    // Espectador ate a 1.17: fica com o stream da ultima trilha que chega. Tem de sobrar o que mostra a tela.
    const old = new RTCPeerConnection(), oldSignals = []
    let oldStream = null, answered = false
    old.ontrack = e => { oldStream = e.streams[0] ?? oldStream }
    old.onicecandidate = e => e.candidate && sender.onSignal({ from:'old', type:'ice', sid:'old', dir:'up', candidate:e.candidate.toJSON() })
    rooms.set('old', { me:{ id:'old' }, leave: () => old.close(), async onSignal({ type, sdp, candidate }) {
      if (type === 'ice') return answered ? old.addIceCandidate(candidate) : oldSignals.push(candidate)
      if (type !== 'offer') return
      await old.setRemoteDescription(sdp)
      answered = true
      for (const c of oldSignals.splice(0)) await old.addIceCandidate(c)
      await old.setLocalDescription(await old.createAnswer())
      await sender.onSignal({ from:'old', type:'answer', sid:'old', sdp:old.localDescription.toJSON() })
    } })
    await sender.onSignal({ from:'old', type:'request', sid:'old' })
    await playing({ me:{ id:'old' }, inPc:old })
    const screen = document.createElement('video')
    screen.muted = true
    screen.srcObject = oldStream
    screen.play().catch(() => {})
    for (let i = 0; i < 30 && !screen.videoWidth; i++) await wait(100)
    const oldViewer = screen.videoWidth > 0
    await wait(350)
    return {
      ownerOnly, oldViewer, firstAdvanced, firstPreserved, secondAdvanced: await decoded(b) > second,
      renewed: calls >= 2 && config.some(server => [server.urls].flat().includes('turn:127.0.0.1:9')),
      independent: !sender.out.has('a') && sender.out.has('b'),
    }
  } finally {
    for (const room of rooms.values()) room.leave()
    clearInterval(ticker)
    window.fetch = actualFetch
  }
})()
