// Retransmissor (TURN): quanto do gratuito ja foi usado e quem pode usar. O ExpressTURN nao informa o consumo, entao cada
// app soma o que passou pelas proprias conexoes. A cota e do dono: ele sempre pode usar; os outros, so numa call com ele.
// Quem decide e o servidor (public.relay_allowed); aqui os apps tambem soltam a conexao retransmitida quando ele sai.
export const RELAY_OWNER = 'yago' // o mesmo nome esta em private.is_relay_owner()
export const isRelayOwner = (name) => String(name ?? '').toLowerCase() === RELAY_OWNER

export const RELAY_QUOTA = 1000e9
// O que entra no retransmissor tambem sai. O provedor nao diz como conta: supor os dois sentidos erra para mais.
const PASSES = 2
const POLL_MS = 5000
const SEND_MS = 60000
export const ABSENT_MS = 45000 // dono fora da presenca (o canal dele pode estar so reabrindo)
const KEY = 'visor.relayPending'

export const isTurn = (server) => [server?.urls].flat().some((u) => /^turns?:/i.test(u))

// Bytes de cada par que sai pelo retransmissor deste lado (quem aluga o endereco e quem gasta) e se a rota em uso passa por um.
export function relayTraffic(report) {
  const pairs = new Map()
  let selected = null
  for (const stat of report.values()) {
    if (stat.type === 'transport' && stat.selectedCandidatePairId) selected = report.get(stat.selectedCandidatePairId) ?? selected
    if (stat.type !== 'candidate-pair') continue
    if (!selected && stat.nominated && stat.state === 'succeeded') selected = stat
    if (report.get(stat.localCandidateId)?.candidateType === 'relay') pairs.set(stat.id, (stat.bytesSent ?? 0) + (stat.bytesReceived ?? 0))
  }
  const type = (id) => report.get(id)?.candidateType
  return { pairs, relayed: !!selected && [type(selected.localCandidateId), type(selected.remoteCandidateId)].includes('relay') }
}

// send(bytes) resolve true quando o servidor somou.
export function createRelayMeter({ send, storage, now = Date.now }) {
  const links = new Set()
  let pending = 0, loaded = false, nextAt = 0, failed = false, busy = false, timer = null

  function load() {
    if (loaded) return
    loaded = true
    try {
      pending += Math.max(0, Number(storage?.getItem(KEY)) || 0)
      storage?.removeItem(KEY)
    } catch { /* sem armazenamento */ }
  }

  async function sample(link) {
    const closed = link.pc.connectionState === 'closed'
    const report = await link.pc.getStats().catch(() => null)
    if (closed) links.delete(link)
    if (!report) return
    const { pairs, relayed } = relayTraffic(report)
    for (const [id, bytes] of pairs) {
      pending += Math.max(0, bytes - (link.seen.get(id) ?? 0))
      link.seen.set(id, bytes)
    }
    if (closed || !relayed || link.allowed()) { link.blockedAt = null; return }
    link.blockedAt ??= now()
    if (now() - link.blockedAt >= ABSENT_MS) { link.blockedAt = null; link.cut() }
  }

  async function flush() {
    const due = links.size || failed ? now() >= nextAt : true
    if (!pending || !due) return
    const bytes = pending
    nextAt = now() + SEND_MS
    failed = !await send(bytes).catch(() => false)
    if (!failed) pending -= bytes
  }

  async function tick() {
    if (busy) return
    busy = true
    try {
      await Promise.all([...links].map(sample))
      await flush()
    } finally { busy = false }
    if (!links.size && !pending) { clearInterval(timer); timer = null }
  }

  return {
    // allowed: esta conexao pode usar o retransmissor agora? cut: o que fazer quando nao pode mais.
    watch(pc, { allowed = () => true, cut = () => {} } = {}) {
      load()
      links.add({ pc, allowed, cut, seen: new Map(), blockedAt: null })
      timer ??= setInterval(() => void tick(), POLL_MS)
      return pc
    },
    tick,
    // Fechando o app: o que falta enviar fica para a proxima vez.
    save() {
      if (!pending) return
      try { storage?.setItem(KEY, String((Number(storage.getItem(KEY)) || 0) + pending)); pending = 0 } catch { /* sem armazenamento */ }
      loaded = false
    },
    stop() { clearInterval(timer); timer = null; links.clear() },
  }
}

export const relayUsed = (bytes) => bytes * PASSES
const number = (n) => n.toLocaleString('pt-BR', { maximumFractionDigits: n < 10 ? 1 : 0 })
// Gasto de uma call a partir do total do mes: quanto desde a entrada e o ritmo por hora. Os apps somam uma vez por minuto,
// entao o ritmo e medido entre mudancas do total: comparar leituras quaisquer contaria um minuto a mais ou a menos.
const RATE_WINDOW_MS = 5 * 60000
const RATE_MIN_MS = 100000
const RATE_IDLE_MS = 150000 // sem nada novo por mais que isso: o consumo parou
export function createCallUsage() {
  let from = null, last = 0, readAt = 0, changes = []
  return {
    add(bytes, at = Date.now()) {
      if (from == null || bytes < last) { from = bytes; changes = [] } // primeira leitura, ou o mes virou
      else if (bytes > last) changes.push({ at, bytes })
      last = bytes
      readAt = at
      while (changes.length > 2 && changes[1].at <= at - RATE_WINDOW_MS) changes.shift()
    },
    get spent() { return from == null ? 0 : last - from },
    // Bytes por hora; nulo enquanto nao ha medida suficiente.
    get perHour() {
      const first = changes[0], end = changes.at(-1)
      if (!first) return null
      if (readAt - end.at > RATE_WINDOW_MS) return 0
      const until = readAt - end.at > RATE_IDLE_MS ? readAt : end.at
      return until - first.at < RATE_MIN_MS ? null : (end.bytes - first.bytes) / (until - first.at) * 3600000
    },
  }
}

// Consumo de uma call: em MB ate 1 GB, para o numero andar enquanto se olha.
export function relayAmount(bytes) {
  const used = relayUsed(Math.max(0, bytes))
  return used < 1e9 ? `${Math.floor(used / 1e6)} MB` : `${number(used / 1e9)} GB`
}
export function relayLabel(bytes) {
  const used = relayUsed(bytes)
  return { ratio: used / RELAY_QUOTA, percent: Math.floor(used / RELAY_QUOTA * 100) + '%', text: `${number(used / 1e9)} de ${RELAY_QUOTA / 1e9} GB` }
}
